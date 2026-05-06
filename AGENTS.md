# AGENTS.md

## Cursor Cloud specific instructions

### Overview

This is **idaddy-demo**, a single-service Node.js/Express application that proxies the 童锐网络 (iDaddy) Open Platform API for browsing/reviewing children's educational audio content.

### Running the application

```bash
node server.js
```

The server starts on port 3456 (configurable via `PORT` env var). It gracefully degrades without PostgreSQL — review persistence won't work, but category/content browsing via API proxy is fully functional.

### Key notes

- **No lint, test, or build scripts** are defined in `package.json`. The only script is `npm start` → `node server.js`.
- **PostgreSQL is optional**: Without `DATABASE_URL` env var, the server logs "将以无数据库模式启动" and starts without review persistence. All proxy/browsing features still work.
- **External network access required**: The app proxies requests to `open.idaddy.cn` (API) and `cdn-open.idaddy.cn` (CDN). Without network access to these hosts, content browsing will fail.
- **Single-page frontend**: `public/index.html` is a self-contained SPA with embedded CSS/JS — no bundler or transpilation needed.
- **Node.js >= 18** is required (uses features from that version).
