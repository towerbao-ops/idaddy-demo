const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3456;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// ============ PostgreSQL ============

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false,
});

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reviews (
      work_id TEXT PRIMARY KEY,
      work_name TEXT NOT NULL DEFAULT '',
      work_data JSONB NOT NULL DEFAULT '{}',
      audios JSONB NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT '待审核',
      note TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  console.log('数据库表已就绪');
}

// ============ Review API ============

app.get('/api/reviews', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM reviews ORDER BY updated_at DESC');
    const result = {};
    for (const row of rows) {
      result[row.work_id] = {
        workId: row.work_id,
        workName: row.work_name,
        workData: row.work_data,
        audios: row.audios,
        status: row.status,
        note: row.note,
        updatedAt: row.updated_at,
      };
    }
    res.json(result);
  } catch (e) {
    console.error('查询审核数据失败:', e.message);
    res.json({});
  }
});

app.post('/api/review', async (req, res) => {
  const { workId, status, note, workData, audios } = req.body;
  if (!workId) return res.status(400).json({ error: 'workId required' });

  try {
    await pool.query(`
      INSERT INTO reviews (work_id, work_name, work_data, audios, status, note, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, NOW())
      ON CONFLICT (work_id) DO UPDATE SET
        work_name = EXCLUDED.work_name,
        work_data = EXCLUDED.work_data,
        audios = EXCLUDED.audios,
        status = EXCLUDED.status,
        note = EXCLUDED.note,
        updated_at = NOW()
    `, [
      workId,
      (workData && workData.name) || '',
      JSON.stringify(workData || {}),
      JSON.stringify(audios || []),
      status || '待审核',
      note || '',
    ]);
    res.json({ success: true });
  } catch (e) {
    console.error('保存审核数据失败:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/export', async (req, res) => {
  const XLSX = require('xlsx');

  try {
    const { rows } = await pool.query('SELECT * FROM reviews ORDER BY updated_at DESC');
    const workRows = [];
    const audioRows = [];

    for (const row of rows) {
      const w = row.work_data || {};
      const audios = row.audios || [];

      workRows.push({
        '作品ID': row.work_id,
        '作品名称': row.work_name,
        '演播': w.performer || '',
        '作者': w.author || '',
        '简介': w.description || w.intro || '',
        '适龄范围': (w.age_from != null && w.age_to != null) ? `${w.age_from}-${w.age_to}岁` : '',
        '标签': w.tags || '',
        '分类': Array.isArray(w.cats) ? w.cats.map(c => c.name).join(', ') : '',
        '审核状态': row.status,
        '备注': row.note,
        '审核时间': row.updated_at ? new Date(row.updated_at).toLocaleString('zh-CN') : '',
        '声音数量': audios.length,
      });

      for (const a of audios) {
        audioRows.push({
          '作品ID': row.work_id,
          '作品名称': row.work_name,
          '审核状态': row.status,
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
  } catch (e) {
    console.error('导出失败:', e.message);
    res.status(500).json({ error: e.message });
  }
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

// ============ Start ============

initDB()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`iDaddy Demo 服务器已启动: http://localhost:${PORT}`);
    });
  })
  .catch((e) => {
    console.error('数据库初始化失败:', e.message);
    console.log('将以无数据库模式启动（审核数据不会持久化）');
    app.listen(PORT, () => {
      console.log(`iDaddy Demo 服务器已启动(无DB): http://localhost:${PORT}`);
    });
  });
