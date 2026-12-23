package book

import (
	"context"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/google/uuid"

	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// useS3 replaces the storage with a new bucket on the S3 server of .env.example.
func (e *env) useS3() {
	e.Helper()
	endpoint, id, secret := os.Getenv("S3_TEST_ENDPOINT"), os.Getenv("S3_TEST_ACCESS_KEY_ID"), os.Getenv("S3_TEST_SECRET_ACCESS_KEY")
	if endpoint == "" {
		if os.Getenv("CI") != "" {
			e.Fatal("S3_TEST_ENDPOINT must be set in CI")
		}
		e.Skip("S3_TEST_ENDPOINT is not set (see .env.example)")
	}
	bucket := "ab-016-" + uuid.NewString()[:8]
	client := s3.New(s3.Options{BaseEndpoint: &endpoint, Region: "auto", UsePathStyle: true, Credentials: credentials.NewStaticCredentialsProvider(id, secret, "")})
	if _, err := client.CreateBucket(e.Context(), &s3.CreateBucketInput{Bucket: &bucket}); err != nil {
		e.Fatal(err)
	}
	r2, err := storage.NewR2(storage.R2Options{Endpoint: endpoint, Bucket: bucket, AccessKeyID: id, SecretAccessKey: secret})
	if err != nil {
		e.Fatal(err)
	}
	e.store.Storage = r2
	e.Cleanup(func() {
		ctx := context.Background()
		for _, key := range e.objects() {
			_ = r2.Delete(ctx, key)
		}
		if _, err := client.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(bucket)}); err != nil {
			e.Errorf("delete bucket: %v", err)
		}
	})
}

// send makes the presigned request like the browser.
func (e *env) send(p *presignedPut, content string) {
	e.Helper()
	req, err := http.NewRequestWithContext(e.Context(), p.Method, p.URL, strings.NewReader(content))
	if err != nil {
		e.Fatal(err)
	}
	for name, value := range p.Headers {
		req.Header.Set(name, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if body, _ := io.ReadAll(resp.Body); resp.StatusCode != http.StatusOK {
		e.Fatalf("PUT: status %d: %s", resp.StatusCode, body)
	}
}

func TestUploadToS3(t *testing.T) {
	e := newEnv(t, nil)
	e.useS3()
	start := func() uploadSession {
		rec := e.createUpload(1, `{"filename":"Buku.pdf","size_bytes":1,"cover":{"size_bytes":1}}`)
		if rec.Code != http.StatusCreated {
			t.Fatalf("status %d: %s", rec.Code, rec.Body)
		}
		rec.Code = http.StatusOK
		return decode[uploadSession](e, rec)
	}
	pdf := fixture(t, "text-with-metadata.pdf")

	first := start()
	e.wantError(e.complete(first.UploadID), 409, "upload_incomplete")
	e.send(first.PDF, pdf)
	e.send(first.Cover, jpegImage(t, 60, 80))
	// Replaced after it was checked: the copy must fail.
	e.store.beforeCopy = func() error { e.send(first.PDF, pdf+"\n"); return nil }
	e.wantError(e.complete(first.UploadID), 409, "upload_incomplete")
	e.store.beforeCopy = nil
	e.send(first.PDF, pdf)
	created := decode[uploadResult](e, e.complete(first.UploadID))
	if created.Status != "created" || created.CoverStatus != "ok" {
		t.Errorf("got %+v", created)
	}
	files := []string{storage.BookKey(first.UploadID), storage.CoverKey(first.UploadID)}
	e.wantObjects("created", files...)
	o, err := e.store.Open(t.Context(), files[0], storage.Range{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = o.Body.Close() }()
	if got, err := io.ReadAll(o.Body); err != nil || string(got) != pdf || o.ContentType != "application/pdf" {
		t.Errorf("stored %d bytes of %s, %v", len(got), o.ContentType, err)
	}

	second := start()
	e.send(second.PDF, pdf)
	if dup := decode[uploadResult](e, e.complete(second.UploadID)); dup.Status != "skipped_duplicate" || *dup.ExistingBookID != created.Book.ID || dup.CoverStatus != "missing" {
		t.Errorf("got %+v", dup)
	}
	for file, code := range map[string]string{"not-a-pdf.pdf": "invalid_pdf", "encrypted-user-password.pdf": "password_protected"} {
		s := start()
		e.send(s.PDF, fixture(t, file))
		e.wantError(e.complete(s.UploadID), 422, code)
	}
	e.wantObjects("after the refusals", files...)
	e.deleteBook(created.Book.ID)
	e.wantObjects("after deleting the book")
}
