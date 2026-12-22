package storage

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// newMinIO returns an R2 client for a new bucket on the S3 server given by
// S3_TEST_ENDPOINT, S3_TEST_ACCESS_KEY_ID and S3_TEST_SECRET_ACCESS_KEY.
func newMinIO(t *testing.T) *R2 {
	t.Helper()
	endpoint := os.Getenv("S3_TEST_ENDPOINT")
	if endpoint == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("S3_TEST_ENDPOINT must be set in CI")
		}
		t.Skip("S3_TEST_ENDPOINT is not set (see .env.example)")
	}
	s, err := NewR2(R2Options{
		Endpoint:        endpoint,
		Bucket:          "ab-005-" + newID()[:8],
		AccessKeyID:     os.Getenv("S3_TEST_ACCESS_KEY_ID"),
		SecretAccessKey: os.Getenv("S3_TEST_SECRET_ACCESS_KEY"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.client.CreateBucket(t.Context(), &s3.CreateBucketInput{Bucket: &s.bucket}); err != nil {
		t.Fatalf("create bucket: %v", err)
	}
	t.Cleanup(func() { // the tests delete their objects
		if _, err := s.client.DeleteBucket(context.WithoutCancel(t.Context()), &s3.DeleteBucketInput{Bucket: &s.bucket}); err != nil {
			t.Errorf("delete bucket: %v", err)
		}
	})
	return s
}

func TestR2Contract(t *testing.T) { testContract(t, newMinIO(t)) }

// A wrong bucket name must not look like a missing object.
func TestR2MissingBucket(t *testing.T) {
	s := newMinIO(t)
	missing := &R2{client: s.client, presign: s.presign, bucket: "ab-005-missing"}
	_, err := missing.Open(t.Context(), BookKey(newID()), Range{})
	if err == nil || errors.Is(err, ErrNotFound) {
		t.Errorf("Open: %v", err)
	}
}

func testR2(t *testing.T, endpoint string) *R2 {
	t.Helper()
	s, err := NewR2(R2Options{Endpoint: endpoint, Bucket: "agam-bookshelf", AccessKeyID: "id", SecretAccessKey: "secret"})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// The presigned URLs must look like the examples in api/paths/*.yaml.
func TestR2PresignedURL(t *testing.T) {
	s := testR2(t, "https://abc123.r2.cloudflarestorage.com")
	key := UploadPDFKey(newID())
	put, err := s.PresignPut(t.Context(), key, DefaultPresignTTL)
	if err != nil {
		t.Fatal(err)
	}
	get, err := s.PresignGet(t.Context(), key, GetOptions{TTL: DefaultPresignTTL, ContentDisposition: "inline"})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ raw, signed, disposition string }{
		{put.URL, "content-type;host", ""},
		{get.URL, "host", "inline"},
	} {
		u, err := url.Parse(tc.raw)
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		if u.Scheme != "https" || u.Host != "abc123.r2.cloudflarestorage.com" || u.Path != "/agam-bookshelf/"+key {
			t.Errorf("URL = %s", tc.raw)
		}
		if q.Get("X-Amz-SignedHeaders") != tc.signed || q.Get("X-Amz-Expires") != "900" ||
			q.Get("response-content-disposition") != tc.disposition {
			t.Errorf("query = %v", q)
		}
		if strings.Contains(strings.ToLower(tc.raw), "checksum") {
			t.Errorf("URL has a checksum of the empty body: %s", tc.raw)
		}
	}
}

func TestR2Errors(t *testing.T) {
	status, code := 0, ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte("<Error><Code>" + code + "</Code></Error>"))
	}))
	defer srv.Close()
	s := testR2(t, srv.URL)
	mapped := []error{ErrNotFound, ErrInvalidRange, ErrPreconditionFailed}
	for _, tc := range []struct {
		status int
		code   string
		want   error
	}{
		{404, "NoSuchKey", ErrNotFound},
		{404, "NoSuchBucket", nil},
		{403, "AccessDenied", nil},
		{416, "InvalidRange", ErrInvalidRange},
		{412, "PreconditionFailed", ErrPreconditionFailed},
	} {
		status, code = tc.status, tc.code
		_, err := s.Open(t.Context(), BookKey(newID()), Range{})
		if err == nil {
			t.Fatalf("%s: no error", tc.code)
		}
		for _, m := range mapped {
			if errors.Is(err, m) != errors.Is(tc.want, m) {
				t.Errorf("%s: error = %v, want %v", tc.code, err, tc.want)
			}
		}
	}
	status, code = 403, "AccessDenied"
	n := 0
	for _, err := range s.List(t.Context(), BooksPrefix) {
		n++
		if err == nil {
			t.Error("List: no error")
		}
	}
	if n != 1 {
		t.Errorf("List yields %d times, want one error", n)
	}
	status, code = 206, ""
	if _, err := s.Open(t.Context(), BookKey(newID()), Range{Offset: 1}); err == nil {
		t.Error("Open accepts a range response without Content-Range")
	}
}

func TestNewR2Validation(t *testing.T) {
	good := R2Options{Endpoint: "https://x.example", Bucket: "b", AccessKeyID: "id", SecretAccessKey: "s"}
	for name, edit := range map[string]func(*R2Options){
		"bucket":   func(o *R2Options) { o.Bucket = "" },
		"key id":   func(o *R2Options) { o.AccessKeyID = "" },
		"secret":   func(o *R2Options) { o.SecretAccessKey = "" },
		"endpoint": func(o *R2Options) { o.Endpoint = "" },
		"scheme":   func(o *R2Options) { o.Endpoint = "ftp://x.example" },
	} {
		o := good
		edit(&o)
		if _, err := NewR2(o); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// deploy/r2-cors.json must allow what docs/api-conventions.md §8 promises.
// The structure is the one `wrangler r2 bucket cors set --file` reads.
func TestR2CORSConfig(t *testing.T) {
	b, err := os.ReadFile("../../deploy/r2-cors.json")
	if err != nil {
		t.Fatal(err)
	}
	var cfg struct {
		Rules []struct {
			Allowed struct {
				Origins, Methods, Headers []string
			}
			ExposeHeaders []string
		}
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.Rules) != 1 {
		t.Fatalf("%d rules", len(cfg.Rules))
	}
	r := cfg.Rules[0]
	if !slices.Equal(r.Allowed.Origins, []string{"https://book.agamtech.id"}) {
		t.Errorf("origins = %q", r.Allowed.Origins)
	}
	put, err := testR2(t, "https://x.example").PresignPut(t.Context(), BookKey(newID()), time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	headers := []string{"Range"}
	for name := range put.Headers {
		headers = append(headers, name)
	}
	for _, c := range []struct{ got, want []string }{
		{r.Allowed.Methods, []string{"GET", "PUT"}},
		{r.Allowed.Headers, headers},
		{r.ExposeHeaders, []string{"Content-Range", "Accept-Ranges", "Content-Length"}},
	} {
		for _, w := range c.want {
			if !slices.Contains(c.got, w) {
				t.Errorf("%q lacks %s", c.got, w)
			}
		}
	}
}
