package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"iter"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
)

// R2Options configures NewR2. All fields are required.
type R2Options struct {
	Endpoint        string // https://<account-id>.r2.cloudflarestorage.com
	Bucket          string
	AccessKeyID     string
	SecretAccessKey string
}

// R2 stores objects in a Cloudflare R2 bucket. It also works with other
// S3-compatible servers such as MinIO.
type R2 struct {
	client  *s3.Client
	presign *s3.PresignClient
	bucket  string
}

var _ Storage = (*R2)(nil)

// NewR2 returns a client for the bucket. It does not connect.
func NewR2(o R2Options) (*R2, error) {
	if o.Bucket == "" || o.AccessKeyID == "" || o.SecretAccessKey == "" {
		return nil, errors.New("storage: R2 bucket and credentials are required")
	}
	if u, err := url.Parse(o.Endpoint); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return nil, errors.New("storage: R2 endpoint must be an http(s) URL")
	}
	client := s3.New(s3.Options{
		BaseEndpoint: aws.String(o.Endpoint),
		Region:       "auto",
		Credentials:  credentials.NewStaticCredentialsProvider(o.AccessKeyID, o.SecretAccessKey, ""),
		UsePathStyle: true,
		// The default adds CRC32 checksums. In a presigned PUT that would be
		// the checksum of an empty body, which breaks browser uploads.
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
		ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
	})
	return &R2{client: client, presign: s3.NewPresignClient(client), bucket: o.Bucket}, nil
}

// PresignPut implements Storage.
func (s *R2) PresignPut(ctx context.Context, key string, ttl time.Duration) (PresignedRequest, error) {
	if err := errors.Join(validateKey(key), validateTTL(ttl)); err != nil {
		return PresignedRequest{}, err
	}
	expires := expiry(ttl)
	req, err := s.presign.PresignPutObject(ctx, &s3.PutObjectInput{
		Bucket:      &s.bucket,
		Key:         &key,
		ContentType: aws.String(contentType(key)),
	}, s3.WithPresignExpires(ttl))
	return presigned(req, expires, "presign put", key, err)
}

// PresignGet implements Storage.
func (s *R2) PresignGet(ctx context.Context, key string, opts GetOptions) (PresignedRequest, error) {
	if err := errors.Join(validateKey(key), opts.validate()); err != nil {
		return PresignedRequest{}, err
	}
	in := &s3.GetObjectInput{Bucket: &s.bucket, Key: &key}
	if opts.ContentDisposition != "" {
		in.ResponseContentDisposition = &opts.ContentDisposition
	}
	expires := expiry(opts.TTL)
	req, err := s.presign.PresignGetObject(ctx, in, s3.WithPresignExpires(opts.TTL))
	return presigned(req, expires, "presign get", key, err)
}

// expiry is taken before signing, so it is never later than the real one.
func expiry(ttl time.Duration) time.Time {
	return time.Now().Add(ttl).UTC().Truncate(time.Second)
}

func presigned(req *v4.PresignedHTTPRequest, expires time.Time, op, key string, err error) (PresignedRequest, error) {
	if err != nil {
		return PresignedRequest{}, s3Error(op, key, err)
	}
	headers := map[string]string{}
	for name, values := range req.SignedHeader {
		if !strings.EqualFold(name, "Host") { // set by the client itself
			headers[http.CanonicalHeaderKey(name)] = strings.Join(values, ",")
		}
	}
	return PresignedRequest{URL: req.URL, Method: req.Method, Headers: headers, ExpiresAt: expires}, nil
}

// Open implements Storage.
func (s *R2) Open(ctx context.Context, key string, rng Range) (*Object, error) {
	if err := errors.Join(validateKey(key), rng.validate()); err != nil {
		return nil, err
	}
	in := &s3.GetObjectInput{Bucket: &s.bucket, Key: &key}
	if rng != (Range{}) {
		end := ""
		if rng.Length > 0 {
			end = strconv.FormatInt(rng.Offset+rng.Length-1, 10)
		}
		in.Range = aws.String(fmt.Sprintf("bytes=%d-%s", rng.Offset, end))
	}
	out, err := s.client.GetObject(ctx, in)
	if err != nil {
		return nil, s3Error("open", key, err)
	}
	size := aws.ToInt64(out.ContentLength)
	if in.Range != nil {
		// Content-Range: bytes 0-9/1234
		_, total, _ := strings.Cut(aws.ToString(out.ContentRange), "/")
		if size, err = strconv.ParseInt(total, 10, 64); err != nil {
			_ = out.Body.Close()
			return nil, fmt.Errorf("storage: open %s: unexpected Content-Range %q", key, aws.ToString(out.ContentRange))
		}
	}
	return &Object{
		Info: Info{
			Key:          key,
			Size:         size,
			ContentType:  aws.ToString(out.ContentType),
			ETag:         aws.ToString(out.ETag),
			LastModified: aws.ToTime(out.LastModified),
		},
		Body: out.Body,
	}, nil
}

// Put implements Storage.
func (s *R2) Put(ctx context.Context, key string, r io.Reader, size int64) error {
	if err := validateKey(key); err != nil {
		return err
	}
	body, err := sizedReader(r, size)
	if err != nil {
		return err
	}
	_, err = s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:        &s.bucket,
		Key:           &key,
		Body:          body,
		ContentLength: &size,
		ContentType:   aws.String(contentType(key)),
		// Hashing the payload for the signature would need a second pass, which
		// a plain io.Reader cannot do. TLS protects the content instead.
	}, s3.WithAPIOptions(v4.SwapComputePayloadSHA256ForUnsignedPayloadMiddleware))
	if e, ok := body.(*exactReader); ok && e.err != nil && !errors.Is(e.err, io.EOF) {
		return fmt.Errorf("storage: put %s: %w", key, e.err) // the cause of err
	}
	return s3Error("put", key, err)
}

// Copy implements Storage.
func (s *R2) Copy(ctx context.Context, src, dst, etag string) error {
	if err := validateCopy(src, dst); err != nil {
		return err
	}
	in := &s3.CopyObjectInput{
		Bucket:     &s.bucket,
		Key:        &dst,
		CopySource: aws.String(url.PathEscape(s.bucket) + "/" + src),
	}
	if etag != "" {
		in.CopySourceIfMatch = &etag
	}
	_, err := s.client.CopyObject(ctx, in)
	return s3Error("copy", src, err)
}

// Delete implements Storage.
func (s *R2) Delete(ctx context.Context, key string) error {
	if err := validateKey(key); err != nil {
		return err
	}
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: &s.bucket, Key: &key})
	if err = s3Error("delete", key, err); errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}

// Stat implements Storage.
func (s *R2) Stat(ctx context.Context, key string) (Info, error) {
	if err := validateKey(key); err != nil {
		return Info{}, err
	}
	out, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: &s.bucket, Key: &key})
	if err != nil {
		return Info{}, s3Error("stat", key, err)
	}
	return Info{
		Key:          key,
		Size:         aws.ToInt64(out.ContentLength),
		ContentType:  aws.ToString(out.ContentType),
		ETag:         aws.ToString(out.ETag),
		LastModified: aws.ToTime(out.LastModified),
	}, nil
}

// List implements Storage.
func (s *R2) List(ctx context.Context, prefix string) iter.Seq2[Info, error] {
	return func(yield func(Info, error) bool) {
		if err := validatePrefix(prefix); err != nil {
			yield(Info{}, err)
			return
		}
		pages := s3.NewListObjectsV2Paginator(s.client, &s3.ListObjectsV2Input{Bucket: &s.bucket, Prefix: &prefix})
		for pages.HasMorePages() {
			page, err := pages.NextPage(ctx)
			if err != nil {
				yield(Info{}, s3Error("list", prefix, err))
				return
			}
			for _, o := range page.Contents {
				key := aws.ToString(o.Key)
				if validateKey(key) != nil {
					continue
				}
				if !yield(Info{
					Key:          key,
					Size:         aws.ToInt64(o.Size),
					ContentType:  contentType(key),
					ETag:         aws.ToString(o.ETag),
					LastModified: aws.ToTime(o.LastModified),
				}, nil) {
					return
				}
			}
		}
	}
}

// s3Error maps S3 error codes to the errors of this package. Other 404s, such
// as NoSuchBucket, stay unmapped because they are configuration errors.
func s3Error(op, key string, err error) error {
	if err == nil {
		return nil
	}
	var api smithy.APIError
	if errors.As(err, &api) {
		switch api.ErrorCode() {
		case "NoSuchKey", "NotFound": // NotFound: HEAD responses have no body
			err = ErrNotFound
		case "InvalidRange":
			err = ErrInvalidRange
		case "PreconditionFailed":
			err = ErrPreconditionFailed
		}
	}
	return fmt.Errorf("storage: %s %s: %w", op, key, err)
}
