const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3456;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

function proxyRequest(targetHost, targetPath, postBody, res) {
  const options = {
    hostname: targetHost,
    port: 80,
    path: targetPath,
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(postBody),
    },
  };

  const proxyReq = http.request(options, (proxyRes) => {
    let data = '';
    proxyRes.on('data', (chunk) => (data += chunk));
    proxyRes.on('end', () => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(data);
    });
  });

  proxyReq.on('error', (err) => {
    res.status(500).json({ retcode: 1, message: err.message });
  });

  proxyReq.write(postBody);
  proxyReq.end();
}

app.post('/proxy/api/v3/*', (req, res) => {
  const apiPath = '/api/v3/' + req.params[0];
  const postBody = new URLSearchParams(req.body).toString();
  proxyRequest('open.idaddy.cn', apiPath, postBody, res);
});

app.get('/proxy/cdn/*', (req, res) => {
  const cdnPath = '/' + req.params[0];
  const token = req.query.token || '';
  const fullUrl = token
    ? `http://cdn-open.idaddy.cn${cdnPath}?token=${token}`
    : `http://cdn-open.idaddy.cn${cdnPath}`;

  http.get(fullUrl, (cdnRes) => {
    if (cdnRes.statusCode >= 300 && cdnRes.statusCode < 400 && cdnRes.headers.location) {
      const redirectUrl = cdnRes.headers.location;
      const getter = redirectUrl.startsWith('https') ? https : http;
      getter.get(redirectUrl, (finalRes) => {
        res.setHeader('Content-Type', finalRes.headers['content-type'] || 'audio/mpeg');
        res.setHeader('Content-Length', finalRes.headers['content-length'] || '');
        res.setHeader('Accept-Ranges', 'bytes');
        finalRes.pipe(res);
      }).on('error', (err) => res.status(500).send(err.message));
    } else {
      res.setHeader('Content-Type', cdnRes.headers['content-type'] || 'audio/mpeg');
      if (cdnRes.headers['content-length']) {
        res.setHeader('Content-Length', cdnRes.headers['content-length']);
      }
      res.setHeader('Accept-Ranges', 'bytes');
      cdnRes.pipe(res);
    }
  }).on('error', (err) => {
    res.status(500).send(err.message);
  });
});

app.get('/download/cdn/*', (req, res) => {
  const cdnPath = '/' + req.params[0];
  const token = req.query.token || '';
  const filename = req.query.filename || 'audio.mp3';
  const fullUrl = token
    ? `http://cdn-open.idaddy.cn${cdnPath}?token=${token}`
    : `http://cdn-open.idaddy.cn${cdnPath}`;

  http.get(fullUrl, (cdnRes) => {
    const pipeResponse = (sourceRes) => {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
      if (sourceRes.headers['content-length']) {
        res.setHeader('Content-Length', sourceRes.headers['content-length']);
      }
      sourceRes.pipe(res);
    };

    if (cdnRes.statusCode >= 300 && cdnRes.statusCode < 400 && cdnRes.headers.location) {
      const getter = cdnRes.headers.location.startsWith('https') ? https : http;
      getter.get(cdnRes.headers.location, pipeResponse)
        .on('error', (err) => res.status(500).send(err.message));
    } else {
      pipeResponse(cdnRes);
    }
  }).on('error', (err) => {
    res.status(500).send(err.message);
  });
});

app.listen(PORT, () => {
  console.log(`iDaddy Demo 服务器已启动: http://localhost:${PORT}`);
});
