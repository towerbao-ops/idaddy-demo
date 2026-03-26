const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3456;
const DATA_FILE = path.join(__dirname, 'data', 'reviews.json');

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// ============ Review Data Storage ============

function ensureDataDir() {
  const dir = path.dirname(DATA_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function readReviews() {
  ensureDataDir();
  if (!fs.existsSync(DATA_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}

function writeReviews(data) {
  ensureDataDir();
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
}

// ============ Review API ============

app.get('/api/reviews', (req, res) => {
  res.json(readReviews());
});

app.post('/api/review', (req, res) => {
  const { workId, status, note, workData, audios } = req.body;
  if (!workId) return res.status(400).json({ error: 'workId required' });

  const reviews = readReviews();
  reviews[workId] = {
    workId,
    workName: (workData && workData.name) || '',
    workData: workData || {},
    audios: audios || [],
    status: status || '待审核',
    note: note || '',
    updatedAt: new Date().toISOString(),
  };
  writeReviews(reviews);
  res.json({ success: true });
});

app.get('/api/export', (req, res) => {
  const XLSX = require('xlsx');

  const reviews = readReviews();
  const workRows = [];
  const audioRows = [];

  for (const r of Object.values(reviews)) {
    const w = r.workData || {};
    const audios = r.audios || [];

    workRows.push({
      '作品ID': r.workId,
      '作品名称': r.workName,
      '演播': w.performer || '',
      '作者': w.author || '',
      '简介': w.description || w.intro || '',
      '适龄范围': (w.age_from != null && w.age_to != null) ? `${w.age_from}-${w.age_to}岁` : '',
      '标签': w.tags || '',
      '分类': Array.isArray(w.cats) ? w.cats.map(c => c.name).join(', ') : '',
      '审核状态': r.status,
      '备注': r.note,
      '审核时间': r.updatedAt ? new Date(r.updatedAt).toLocaleString('zh-CN') : '',
      '声音数量': audios.length,
    });

    for (const a of audios) {
      audioRows.push({
        '作品ID': r.workId,
        '作品名称': r.workName,
        '审核状态': r.status,
        '声音ID': a.id || '',
        '声音名称': a.name || '',
        '声音类型': a.type === 0 ? '内容' : a.type === 1 ? '花絮' : a.type === 2 ? '预告片' : String(a.type ?? ''),
        '时长(秒)': a.duration || '',
        '文件大小(字节)': a.file_size || '',
        '状态': a.status === 0 ? '正常' : a.status === 4 ? '停用' : String(a.status ?? ''),
      });
    }
  }

  if (workRows.length === 0) {
    workRows.push({ '作品ID': '', '作品名称': '暂无审核数据' });
  }

  const ws1 = XLSX.utils.json_to_sheet(workRows);
  ws1['!cols'] = [
    { wch: 20 }, { wch: 30 }, { wch: 15 }, { wch: 15 },
    { wch: 50 }, { wch: 12 }, { wch: 30 }, { wch: 20 },
    { wch: 10 }, { wch: 30 }, { wch: 22 }, { wch: 10 },
  ];

  const ws2 = XLSX.utils.json_to_sheet(audioRows.length ? audioRows : [{ '作品ID': '', '声音ID': '暂无数据' }]);
  ws2['!cols'] = [
    { wch: 20 }, { wch: 30 }, { wch: 10 }, { wch: 22 },
    { wch: 30 }, { wch: 10 }, { wch: 10 }, { wch: 15 }, { wch: 8 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws1, '作品审核');
  XLSX.utils.book_append_sheet(wb, ws2, '声音明细');

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const dateStr = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="review-export-${dateStr}.xlsx"`);
  res.send(Buffer.from(buf));
});

// ============ API Proxy ============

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
