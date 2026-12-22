//go:build !dev

package config

const devBuild = false

// buildEnv uses the process environment only: no .env file, no defaults.
func buildEnv(getenv func(string) string) (func(string) string, error) { return getenv, nil }
