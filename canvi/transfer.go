package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
	"weak"
)

type packFile func() []byte

func (pack packFile) bytes() []byte {
	if pack == nil {
		return nil
	}
	return pack()
}

// Only bytes from the executable can enter these tables. All previews can
// share the same editor code, even though their signed URLs are different.
type packedAssets struct {
	web     map[string]packFile
	editors map[[sha256.Size]byte]packFile
}

// Compress a file on first use. Reuse one writer during a burst of
// requests, but let the collector release its scratch space afterwards.
var packed = sync.OnceValue(newPackedAssets)

func newPackedAssets() packedAssets {
	a := packedAssets{make(map[string]packFile), make(map[[sha256.Size]byte]packFile)}
	var mu sync.Mutex
	var writer weak.Pointer[gzip.Writer]
	for _, pattern := range []string{"web/*.js", "web/*.css", "types/*/*.js"} {
		names, _ := fs.Glob(assets, pattern)
		for _, name := range names {
			pack := sync.OnceValue(func() []byte {
				raw, err := assets.ReadFile(name)
				if err != nil {
					return nil
				}
				mu.Lock()
				defer mu.Unlock()
				var buf bytes.Buffer
				z := writer.Value()
				if z == nil {
					z = gzip.NewWriter(&buf)
					writer = weak.Make(z)
				} else {
					z.Reset(&buf)
				}
				z.Write(raw)
				if z.Close() != nil || buf.Len() >= len(raw) {
					return nil
				}
				return buf.Bytes()
			})
			if file, ok := strings.CutPrefix(name, "web/"); ok {
				a.web["/_/"+file] = pack
			} else if raw, err := assets.ReadFile(name); err == nil {
				a.editors[sha256.Sum256(raw)] = pack
			}
		}
	}
	return a
}

func compressible(contentType string) bool {
	media, _, _ := strings.Cut(contentType, ";")
	return strings.HasPrefix(media, "text/") || media == "application/javascript" || media == "application/json"
}

// Never put private page content or writer state into the shared asset table.
func compressPage(prefix, body []byte) []byte {
	var buf bytes.Buffer
	z, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	z.Write(prefix)
	z.Write(body)
	if z.Close() != nil || buf.Len() >= len(prefix)+len(body) {
		return nil
	}
	return buf.Bytes()
}

// Use gzip only when explicitly requested. Leave ranges in the original
// representation. Both variants must vary on the same request header.
func wantsGzip(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Add("Vary", "Accept-Encoding")
	if r.Header.Get("Range") != "" {
		return false
	}
	var gzipQ, identityQ float64
	for _, header := range r.Header.Values("Accept-Encoding") {
		for item := range strings.SplitSeq(header, ",") {
			name, params, has := strings.Cut(item, ";")
			q := 1.0
			if has {
				key, value, ok := strings.Cut(params, "=")
				if !ok || !strings.EqualFold(strings.TrimSpace(key), "q") {
					return false
				}
				n, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				if err != nil || !(n >= 0 && n <= 1) {
					return false
				}
				q = n
			}
			switch strings.ToLower(strings.TrimSpace(name)) {
			case "gzip":
				gzipQ = q
			case "identity":
				identityQ = q
			}
		}
	}
	return gzipQ > 0 && gzipQ >= identityQ
}

// ServeContent knows the length of these already encoded bytes. Add the
// encoding only after it has checked preconditions and chosen a body.
type gzipResponse struct{ http.ResponseWriter }

func (w gzipResponse) WriteHeader(code int) {
	if code == http.StatusOK {
		w.Header().Set("Content-Encoding", "gzip")
	}
	w.ResponseWriter.WriteHeader(code)
}

func webFiles(web fs.FS) http.Handler {
	plain := http.StripPrefix("/_/", http.FileServerFS(web))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if ext := path.Ext(p); (ext == ".js" || ext == ".css") && wantsGzip(w, r) {
			if data := packed().web[p].bytes(); data != nil {
				w.Header().Set("ETag", `"`+build+`-gzip"`)
				http.ServeContent(gzipResponse{w}, r, p, time.Time{}, bytes.NewReader(data))
				return
			}
		}
		plain.ServeHTTP(w, r)
	})
}
