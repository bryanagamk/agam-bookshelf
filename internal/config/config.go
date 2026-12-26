// Package config loads and validates the environment variables of PRD §5.
//
// Production builds are strict: every variable without a default must be set
// to a usable value, otherwise Load fails and the server must not start.
// Builds with the tag `dev` read a local .env file, fall back to development
// defaults and allow R2 to be absent (see env_dev.go).
//
// It is an infrastructure package: it must not import other internal packages.
package config

import (
	"fmt"
	"net/mail"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	defaultPort        = 8080
	defaultMaxUploadMB = 500
	maxMaxUploadMB     = 5 * 1024 // R2 accepts at most 5 GiB in a single PUT

	minSessionSecretBytes = 32
	// Same limits as the Password schema in api/components/schemas/users.yaml.
	minPasswordChars = 8
	maxPasswordChars = 128
)

// Config is the validated server configuration.
type Config struct {
	Port          int    // PORT
	DBPath        string // DB_PATH
	SessionSecret Secret // SESSION_SECRET
	AdminEmail    string // ADMIN_EMAIL
	AdminPassword Secret // ADMIN_PASSWORD
	R2            R2
	Litestream    Litestream
	// StorageLocalDir is STORAGE_LOCAL_DIR. It is set only when R2 is not
	// configured, so never in production.
	StorageLocalDir string
	MaxUploadMB     int64 // MAX_UPLOAD_MB
	// AppBaseURL is APP_BASE_URL as an origin: scheme://host[:port], lower
	// case, no default port, no trailing slash. It compares directly with an Origin header.
	AppBaseURL string
	// GoogleBooksAPIKey is GOOGLE_BOOKS_API_KEY. It is optional: if empty, Fetch
	// Info does not use Google Books.
	GoogleBooksAPIKey Secret
	// ServiceWorkerOff is SERVICE_WORKER=off: browsers remove the service worker
	// of the app and its files (docs/runbook.md).
	ServiceWorkerOff bool
}

// R2 is the S3-compatible bucket for PDFs and covers.
type R2 struct {
	Endpoint        string // R2_ENDPOINT
	Bucket          string // R2_BUCKET
	AccessKeyID     Secret // R2_ACCESS_KEY_ID
	SecretAccessKey Secret // R2_SECRET_ACCESS_KEY
}

// Configured reports whether R2 can be used. It is always true in production;
// in dev builds without R2 credentials it is false and R2 is the zero value.
func (r R2) Configured() bool { return r != R2{} }

// Litestream is the backup target. The litestream process reads the variables
// itself; the server only checks that production never runs without them.
type Litestream struct {
	Bucket   string // LITESTREAM_BUCKET
	Endpoint string // LITESTREAM_ENDPOINT
}

// MaxUploadBytes is MaxUploadMB in bytes.
func (c *Config) MaxUploadBytes() int64 { return c.MaxUploadMB << 20 }

// Error lists every configuration problem, so they can be fixed in one go.
// Problems name variables and rules, never values.
type Error struct{ Problems []string }

func (e *Error) Error() string {
	return "invalid configuration: " + strings.Join(e.Problems, "; ")
}

// Load reads the configuration through getenv (normally os.Getenv).
// A validation failure is returned as *Error.
func Load(getenv func(string) string) (*Config, error) {
	getenv, err := buildEnv(getenv)
	if err != nil {
		return nil, err
	}
	return parse(getenv, devBuild)
}

// parse validates the environment. lenient (dev builds) accepts placeholder
// secrets and a missing R2/Litestream configuration.
func parse(getenv func(string) string, lenient bool) (*Config, error) {
	p := &parser{getenv: getenv, lenient: lenient}
	c := &Config{
		Port:          int(p.integer("PORT", defaultPort, 1, 65535)),
		DBPath:        p.required("DB_PATH"),
		SessionSecret: p.sessionSecret("SESSION_SECRET"),
		AdminEmail:    p.email("ADMIN_EMAIL"),
		AdminPassword: p.password("ADMIN_PASSWORD"),
		MaxUploadMB:   p.integer("MAX_UPLOAD_MB", defaultMaxUploadMB, 1, maxMaxUploadMB),
		AppBaseURL:    p.origin("APP_BASE_URL"),

		GoogleBooksAPIKey: Secret(p.value("GOOGLE_BOOKS_API_KEY")),
		ServiceWorkerOff:  !p.onOff("SERVICE_WORKER"),
	}
	// .env.example has an endpoint and bucket but no keys; in dev that means
	// "no R2". Setting only one of the keys is still reported as an error.
	if !lenient || p.value("R2_ACCESS_KEY_ID") != "" || p.value("R2_SECRET_ACCESS_KEY") != "" {
		c.R2 = R2{
			Endpoint:        p.origin("R2_ENDPOINT"),
			Bucket:          p.required("R2_BUCKET"),
			AccessKeyID:     Secret(p.required("R2_ACCESS_KEY_ID")),
			SecretAccessKey: Secret(p.required("R2_SECRET_ACCESS_KEY")),
		}
	} else {
		c.StorageLocalDir = p.required("STORAGE_LOCAL_DIR")
	}
	if !lenient {
		c.Litestream = Litestream{
			Bucket:   p.required("LITESTREAM_BUCKET"),
			Endpoint: p.origin("LITESTREAM_ENDPOINT"),
		}
	}
	if len(p.problems) > 0 {
		return nil, &Error{Problems: p.problems}
	}
	return c, nil
}

type parser struct {
	getenv   func(string) string
	lenient  bool
	problems []string
}

func (p *parser) fail(key, format string, args ...any) {
	p.problems = append(p.problems, key+" "+fmt.Sprintf(format, args...))
}

func (p *parser) value(key string) string { return strings.TrimSpace(p.getenv(key)) }

func (p *parser) required(key string) string {
	v := p.value(key)
	if v == "" {
		p.fail(key, "is required")
	}
	return v
}

func (p *parser) integer(key string, def, lo, hi int64) int64 {
	v := p.value(key)
	if v == "" {
		return def
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n < lo || n > hi {
		p.fail(key, "must be a whole number between %d and %d", lo, hi)
		return def
	}
	return n
}

// onOff is true unless the variable is "off".
func (p *parser) onOff(key string) bool {
	switch strings.ToLower(p.value(key)) {
	case "", "on":
		return true
	case "off":
		return false
	}
	p.fail(key, "must be on or off")
	return true
}

// secret returns the value untrimmed: whitespace may be part of a secret.
func (p *parser) secret(key string) (string, bool) {
	if p.required(key) == "" {
		return "", false
	}
	v := p.getenv(key)
	if !p.lenient && strings.HasPrefix(v, "change-me") {
		p.fail(key, "still has the placeholder value from .env.example")
		return "", false
	}
	return v, true
}

func (p *parser) sessionSecret(key string) Secret {
	v, ok := p.secret(key)
	if ok && len(v) < minSessionSecretBytes {
		p.fail(key, "must be at least %d bytes (openssl rand -base64 48)", minSessionSecretBytes)
	}
	return Secret(v)
}

func (p *parser) password(key string) Secret {
	v, ok := p.secret(key)
	if ok && strings.Trim(v, "\r\n") != v {
		// Typical for a value piped from a file; nobody could log in with it.
		p.fail(key, "must not start or end with a line break")
		return ""
	}
	if n := utf8.RuneCountInString(v); ok && (n < minPasswordChars || n > maxPasswordChars) {
		p.fail(key, "must be %d to %d characters", minPasswordChars, maxPasswordChars)
	}
	return Secret(v)
}

func (p *parser) email(key string) string {
	v := p.required(key)
	if v == "" {
		return ""
	}
	if a, err := mail.ParseAddress(v); err != nil || a.Address != v {
		p.fail(key, "must be an email address")
	}
	return v
}

// validHost is stricter than url.Parse, which accepts the placeholder
// `<account-id>` of .env.example.
var validHost = regexp.MustCompile(`^([a-z0-9._-]+|\[[0-9a-f:]+\])(:[0-9]+)?$`)

// origin accepts scheme://host[:port], optionally with a trailing slash. The
// url.Parse error is not included because it quotes the value.
func (p *parser) origin(key string) string {
	v := p.required(key)
	if v == "" {
		return ""
	}
	u, err := url.Parse(v)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || !validHost.MatchString(strings.ToLower(u.Host)) ||
		u.User != nil || strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != "" {
		p.fail(key, "must be an http(s) URL without path, e.g. https://example.com")
		return ""
	}
	host := strings.ToLower(u.Host)
	if u.Port() != "" {
		port, err := strconv.Atoi(u.Port())
		if err != nil || port < 1 || port > 65535 {
			p.fail(key, "must have a port between 1 and 65535")
			return ""
		}
		host = strings.TrimSuffix(host, ":"+u.Port())
		// Browsers leave the default port out of the Origin header.
		if (u.Scheme == "https" && port != 443) || (u.Scheme == "http" && port != 80) {
			host += ":" + strconv.Itoa(port)
		}
	}
	return u.Scheme + "://" + host
}
