# Provider responses

Written by hand after the public documentation of the Open Library search and
works APIs and the Google Books volumes API. They have not been compared with
real responses. `google-quota.json` is a shortened real response to a request without API key.
The real API reads the key from the `X-Goog-Api-Key` header: a made-up key there is
answered with status 400, `API_KEY_INVALID`.
