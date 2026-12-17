package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const documents = "Documents"
const indexFile = "data/catalog.js"

type editor struct {
	mu         sync.Mutex
	dir, index string
	files      map[string]document
}

func failure(w http.ResponseWriter, status int, err error) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
}

func (e *editor) change(w http.ResponseWriter, r *http.Request) {
	kind, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if kind != "application/json" {
		failure(w, 415, errors.New("请提交 JSON 文档。"))
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 8<<20))
	if err != nil {
		failure(w, 413, err)
		return
	}
	var request change
	if err = decode(body, &request); err != nil {
		failure(w, 400, err)
		return
	}

	e.mu.Lock()
	snapshot, err := saveChange(e.dir, e.index, request)
	e.files = nil
	e.mu.Unlock()
	if err != nil {
		status := http.StatusUnprocessableEntity
		if errors.Is(err, errStale) {
			status = http.StatusConflict
		}
		failure(w, status, err)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(snapshot)
}

func (e *editor) catalog(w http.ResponseWriter, r *http.Request) {
	script, err := e.readPublic("/data/catalog.js")
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	if err != nil {
		msg, _ := json.Marshal(err.Error())
		fmt.Fprintf(w, "window.DocumentsLoadError = %s;", msg)
		return
	}
	w.Write(script)
}

func (e *editor) apiJSON(w http.ResponseWriter, r *http.Request) {
	var data []byte
	var err error
	if r.URL.Path == "/"+schemaFile {
		data, err = e.readSchema()
	} else {
		data, err = e.readPublic(r.URL.Path)
	}
	if errors.Is(err, os.ErrNotExist) {
		failure(w, http.StatusNotFound, errors.New("未找到此公开文档。"))
		return
	}
	if err != nil {
		failure(w, http.StatusInternalServerError, err)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Write(data)
}

func home(w http.ResponseWriter, r *http.Request) {
	html, err := os.ReadFile("index.html")
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write(bytes.Replace(html, []byte(`data-mode="static"`), []byte(`data-mode="editor"`), 1))
}

func (e *editor) handler(port int) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", home)
	mux.HandleFunc("GET /index.html", home)
	mux.HandleFunc("GET /data/catalog.js", e.catalog)
	mux.HandleFunc("GET /data/index.json", e.apiJSON)
	mux.HandleFunc("GET /"+schemaFile, e.apiJSON)
	mux.HandleFunc("GET /"+documents+"/", e.apiJSON)
	mux.HandleFunc("POST /api/change", e.change)
	mux.HandleFunc("GET /foundation.html", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/", http.StatusFound) })
	for _, dir := range []string{"assets", "src"} {
		prefix := "/" + dir + "/"
		mux.Handle("GET "+prefix, http.StripPrefix(prefix, http.FileServer(http.Dir(dir))))
	}
	localhost := fmt.Sprintf("localhost:%d", port)
	address := fmt.Sprintf("127.0.0.1:%d", port)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		origin := r.Header.Get("Origin")
		if (r.Host != address && r.Host != localhost) || (r.Method == http.MethodPost &&
			((origin != "" && origin != "http://"+r.Host) || strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "cross-site"))) {
			failure(w, 403, errors.New("请从本机编辑站点访问。"))
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func run() error {
	build := flag.Bool("build", false, "仅从 Documents 更新静态索引")
	check := flag.Bool("check", false, "核对文档和静态索引，不写入文件")
	scope := flag.String("audit", "", "只读检查 Documents 下的指定子树，. 表示全站")
	expected := flag.String("expect", "", "与独立源码清单 JSON 对比，配合 -audit")
	inventory := flag.Bool("inventory", false, "只向标准输出打印文档清单 JSON，配合 -audit")
	port := flag.Int("port", 8765, "本地编辑端口")
	flag.Parse()
	used := map[string]bool{}
	flag.Visit(func(f *flag.Flag) { used[f.Name] = true })
	if flag.NArg() != 0 {
		return fmt.Errorf("无法识别参数 %q", flag.Args())
	}
	if used["audit"] || used["expect"] || used["inventory"] {
		if *scope == "" || used["port"] || used["build"] || used["check"] || (used["expect"] && *expected == "") {
			return errors.New("请使用 -audit 相对目录 [-expect 源码清单.json] [-inventory]，不能与编辑或索引选项混用")
		}
		return audit(documents, *scope, *expected, *inventory, os.Stdout, os.Stderr)
	}
	if *check && *build {
		return errors.New("-build 和 -check 不能同时使用")
	}
	lib, err := loadLibrary(documents)
	if err != nil {
		return err
	}
	if !*check {
		if err = os.MkdirAll(filepath.Dir(indexFile), 0755); err != nil {
			return err
		}
	}
	if err = lib.publish(indexFile, *check); err != nil {
		return err
	}
	count := 0
	for _, item := range lib.Nodes {
		if item.API != nil {
			count++
		}
	}
	fmt.Printf("%d APIs, %d directories. %s, %s\n", count, len(lib.Nodes)-count, indexFile, manifestPath(indexFile))
	if *build || *check {
		return nil
	}
	listener, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		return err
	}
	defer listener.Close()
	e := editor{dir: documents, index: indexFile}
	server := http.Server{Handler: e.handler(listener.Addr().(*net.TCPAddr).Port), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second}
	fmt.Printf("DocumentsSite  http://%s/  (Ctrl+C to stop)\n", listener.Addr())
	return server.Serve(listener)
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
