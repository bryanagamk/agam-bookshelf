//go:build dev

package main

// listenHost keeps development builds off the network, because they trust the
// X-Dev-User header.
const listenHost = "127.0.0.1"
