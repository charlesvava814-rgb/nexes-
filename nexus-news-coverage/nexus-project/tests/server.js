// Tiny static file server (no dependencies) so tests run over http://, like Netlify does.
const http = require("http");
const fs = require("fs");
const path = require("path");

const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg"
};

function startServer(root) {
    return new Promise(resolve => {
        const server = http.createServer((req, res) => {
            let urlPath = decodeURIComponent(req.url.split("?")[0]);
            if (urlPath.endsWith("/")) urlPath += "index.html";

            const file = path.normalize(path.join(root, urlPath));
            if (!file.startsWith(path.normalize(root))) {
                res.writeHead(403);
                return res.end("Forbidden");
            }

            fs.readFile(file, (error, data) => {
                if (error) {
                    res.writeHead(404);
                    return res.end("Not found: " + urlPath);
                }
                res.writeHead(200, {
                    "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
                    "Cache-Control": "no-store"
                });
                res.end(data);
            });
        });

        server.listen(0, "127.0.0.1", () => {
            resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
        });
    });
}

module.exports = { startServer };
