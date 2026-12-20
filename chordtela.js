/**
 * ChordTela Scraper 
 * Output: JSON ke stdout + simpan ke ./output/<file>.json
 *
 * Commands:
 *   node chordtela.js home
 *   node chordtela.js daftar-isi
 *   node chordtela.js list <a-b|c-d|...|0-9>
 *   node chordtela.js all
 *   node chordtela.js chord <url> [semitone]
 *   node chordtela.js search <query>
 */

const puppeteer = require('puppeteer-extra');
const Stealth   = require('puppeteer-extra-plugin-stealth');
const cheerio   = require('cheerio');
const fs        = require('fs');
const path      = require('path');

puppeteer.use(Stealth());

// ─── CONFIG ────────────────────────────────────────────────────────────────

const BASE       = 'https://www.chordtela.com';
const OUTPUT_DIR = path.join(__dirname, 'output');
const DELAY_MS   = 1500;   // jeda antar request (ms)

const CATEGORIES = [
  'a-b','c-d','e-f','g-h','i-j',
  'k-l','m-n','o-p','q-r','s-t',
  'u-v','w-x','y-z','0-9',
];

// ─── TRANSPOSE TOOL ────────────────────────────────────────────────────────

const NOTES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const FLATS = ['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];

function noteIndex(note) {
  let i = NOTES.indexOf(note);
  if (i === -1) i = FLATS.indexOf(note);
  return i;
}

function transposeChord(chord, semitones) {
  return chord.replace(
    /([A-G][b#]?)(m?(?:maj|min|dim|aug|sus|add|dom)?[0-9]*)/g,
    (_, root, mod) => {
      const idx = noteIndex(root);
      if (idx === -1) return chord;
      const newIdx = ((idx + semitones) % 12 + 12) % 12;
      return NOTES[newIdx] + mod;
    }
  );
}

function transposeHtml(html, semitones) {
  const $ = cheerio.load(html, null, false);
  
  // Remove any anti-copy/anti-iframe script tags injected inside the pre
  $('script').remove();

  if (!semitones || semitones === 0) return $.html();

  $('b.tbi-tooltip').each((_, el) => {
    const b = $(el);
    let chordText = '';
    b.contents().each((_, child) => {
      if (child.type === 'text') {
        chordText += child.data;
      }
    });
    chordText = chordText.trim();
    if (chordText) {
      const newChord = transposeChord(chordText, semitones);
      b.contents().each((_, child) => {
        if (child.type === 'text') {
          child.data = newChord;
        }
      });
      
      // Update custom span class inside the tooltip if any
      const span = b.find('span.custom');
      if (span.length) {
        const cls = span.attr('class') || '';
        const match = cls.match(/tbi-[A-G][b#]?m?/);
        if (match) {
          const oldRoot = match[0].replace('tbi-', '');
          const newRoot = transposeChord(oldRoot, semitones);
          span.attr('class', cls.replace(match[0], 'tbi-' + newRoot));
        }
      }
    }
  });
  return $.html();
}

// ─── HELPERS ───────────────────────────────────────────────────────────────

let _browser = null;

async function getBrowser() {
  if (_browser) return _browser;
  _browser = await puppeteer.launch({
    executablePath : '/data/data/com.termux/files/usr/bin/chromium-browser',
    headless       : true,
    args           : [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--no-first-run',
      '--no-zygote',
      '--single-process',
    ],
  });
  return _browser;
}

async function closeBrowser() {
  if (_browser) { await _browser.close(); _browser = null; }
}

async function getPage(url) {
  const browser = await getBrowser();
  const page    = await browser.newPage();

  await page.setExtraHTTPHeaders({ 'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8' });
  await page.setViewport({ width: 1280, height: 800 });

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });

  // Tunggu sampai tidak ada Cloudflare challenge
  await page.waitForFunction(
    () => !document.title.includes('Attention Required') && !document.title.includes('Just a moment'),
    { timeout: 15_000 }
  ).catch(() => {});

  return page;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function saveJSON(filename, data) {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const file = path.join(OUTPUT_DIR, filename);
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  return file;
}

function log(msg) { process.stderr.write(msg + '\n'); }
function die(msg) { process.stderr.write('[ERROR] ' + msg + '\n'); process.exit(1); }

// ─── SCRAPERS ──────────────────────────────────────────────────────────────

/** Beranda: chord terbaru & pilihan */
async function scrapeHome() {
  log('Scraping Home...');
  const page = await getPage(BASE);

  const latest = await page.$$eval('.widget_recent_entries', (ws) => {
    return ws.map((w, i) => ({
      index : i,
      links : [...w.querySelectorAll('li a')].map(a => ({
        title : a.textContent.trim(),
        url   : a.href,
      })),
    }));
  });

  await page.close();

  const result = {
    success  : true,
    source   : BASE,
    latest   : latest[0]?.links   || [],
    featured : latest[1]?.links   || [],
  };
  const file = saveJSON('home.json', result);
  log(`Home → ${file}  (terbaru: ${result.latest.length}, pilihan: ${result.featured.length})`);
  return result;
}

/** Daftar Isi */
async function scrapeDaftarIsi() {
  log('Scraping Daftar Isi...');
  const page = await getPage(`${BASE}/daftar-isi`);

  const items = await page.evaluate(() => {
    return [...document.querySelectorAll('.post-body a')].map(a => ({
      title : a.textContent.trim(),
      url   : a.href
    })).filter(item => item.title && item.url);
  });

  await page.close();

  const result = {
    success : true,
    source  : `${BASE}/daftar-isi`,
    total   : items.length,
    data    : items,
  };
  const file = saveJSON('daftar-isi.json', result);
  log(`Daftar Isi → ${file}  (${items.length} item)`);
  return result;
}

/** Daftar artis per kategori huruf */
async function scrapeCategory(cat) {
  const url = `${BASE}/chord-gitar-${cat}`;
  log(`Scraping [${cat.toUpperCase()}]  →  ${url}`);
  const page = await getPage(url);

  const artists = await page.evaluate(() => {
    const links = [...document.querySelectorAll('.post-body a')];
    return links
      .map(a => ({ title: a.textContent.trim(), url: a.href }))
      .filter(item => item.url.includes('/chord/') && !item.url.includes('chord-gitar-') && !item.url.includes('daftar-isi'));
  });

  await page.close();

  const result = {
    success  : true,
    category : cat.toUpperCase(),
    source   : url,
    total    : artists.length,
    data     : artists,
  };
  const file = saveJSON(`list-${cat}.json`, result);
  log(`   └─ ${artists.length} artis → ${file}`);
  return result;
}

/** Scrape semua kategori A-B … 0-9 */
async function scrapeAllCategories() {
  log('\n🔤 Scraping semua kategori (14 halaman)...\n');
  const all = {};
  for (const cat of CATEGORIES) {
    all[cat] = await scrapeCategory(cat);
    await sleep(DELAY_MS);
  }
  const result = {
    success    : true,
    categories : CATEGORIES,
    generated  : new Date().toISOString(),
    data       : all,
  };
  const file = saveJSON('all-categories.json', result);
  log(`\nSemua kategori → ${file}`);
  return result;
}

/** Konten chord dari URL postingan */
async function scrapeChord(url, semitones = 0) {
  log(`Scraping chord: ${url}`);
  const page = await getPage(url);

  const raw = await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    const pre = document.querySelector('pre');
    return {
      title   : h1 ? h1.innerText.trim() : document.title,
      html    : pre ? pre.innerHTML : '',
    };
  });

  await page.close();

  const title = raw.title.replace(/\s*\|.*$/, '').trim();
  
  // Transpose chords in HTML offline + remove script tags
  const transposedHtml = transposeHtml(raw.html, semitones);
  
  // Extract text representation from HTML while preserving formatting
  const $ = cheerio.load(transposedHtml, null, false);
  
  // Make sure we clean scripts again just in case
  $('script').remove();
  const textContent = $.text().trim();

  const slug = url.split('/').filter(Boolean).pop().replace('.html', '');
  const result = {
    success     : true,
    title,
    url,
    transpose   : semitones,
    contentHtml : transposedHtml,
    content     : textContent,
  };
  const file = saveJSON(`chord-${slug}.json`, result);
  log(`Chord → ${file}`);
  return result;
}

/** Cari chord */
async function scrapeSearch(query) {
  const searchUrl = `${BASE}/chord-kunci-gitar-dasar-hasil-pencarian?q=${encodeURIComponent(query)}`;
  log(`🔍 Mencari: "${query}"  →  ${searchUrl}`);
  const page = await getPage(searchUrl);

  try {
    await page.waitForSelector('.gsc-webResult', { timeout: 10_000 });
  } catch (e) {
    log('⚠️ Search results element not found / empty.');
  }

  const results = await page.evaluate(() => {
    const list = [];
    document.querySelectorAll('.gsc-webResult a.gs-title').forEach(a => {
      const text = a.textContent.trim();
      const href = a.href;
      if (text && href) {
        list.push({ title: text.replace(/\s*-\s*ChordTela\.com$/i, '').replace(/^Kunci Gitar\s*/i, ''), url: href });
      }
    });
    return list;
  });

  await page.close();

  // Deduplicate results
  const uniqueResults = results.filter((v, i, arr) => arr.findIndex(x => x.url === v.url) === i);

  const result = {
    success : true,
    query,
    source  : searchUrl,
    total   : uniqueResults.length,
    data    : uniqueResults,
  };
  const safeName = query.replace(/[^a-z0-9]/gi, '_').toLowerCase();
  const file     = saveJSON(`search-${safeName}.json`, result);
  log(`Hasil pencarian → ${file}  (${uniqueResults.length} hasil)`);
  return result;
}

// ─── CLI ───────────────────────────────────────────────────────────────────

const HELP = `
   ChordTela Scraper
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Usage:
  node chordtela.js <command> [args]

Commands:
  home                         Chord terbaru & pilihan dari beranda
  daftar-isi                   Scrape semua daftar isi
  list <kategori>              Daftar artis per huruf  (a-b, c-d, ..., 0-9)
  all                          Scrape semua kategori sekaligus
  chord <url> [semitone]       Konten chord + transpose (-6 s/d +6)
  search <query>               Cari chord berdasarkan keyword

Output JSON:  stdout  +  ./output/<file>.json

Contoh:
  node chordtela.js home
  node chordtela.js daftar-isi
  node chordtela.js list a-b
  node chordtela.js list 0-9
  node chordtela.js all
  node chordtela.js chord https://www.chordtela.com/2024/12/roje-firdaus-dulu-hanyo-gurauan.html +2
  node chordtela.js search "dewa 19"
  node chordtela.js search "peterpan"
`;

async function main() {
  const [,, cmd, ...args] = process.argv;

  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(HELP);
    return;
  }

  try {
    let result;

    switch (cmd) {
      case 'home':
        result = await scrapeHome();
        break;

      case 'daftar-isi':
        result = await scrapeDaftarIsi();
        break;

      case 'list': {
        const cat = (args[0] || '').toLowerCase();
        if (!CATEGORIES.includes(cat))
          die(`Kategori tidak valid. Pilih: ${CATEGORIES.join(', ')}`);
        result = await scrapeCategory(cat);
        break;
      }

      case 'all':
        result = await scrapeAllCategories();
        break;

      case 'chord': {
        const url  = args[0];
        const semi = parseInt(args[1] || '0', 10);
        if (!url || !url.includes('chordtela.com'))
          die('URL tidak valid. Harus dari chordtela.com');
        result = await scrapeChord(url, semi);
        break;
      }

      case 'search': {
        const q = args.join(' ').trim();
        if (!q) die('Masukkan kata kunci pencarian');
        result = await scrapeSearch(q);
        break;
      }

      default:
        die(`Perintah tidak dikenal: "${cmd}". Coba: node chordtela.js help`);
    }

    // Output JSON ke stdout
    console.log(JSON.stringify(result, null, 2));

  } catch (e) {
    die(e.message);
  } finally {
    await closeBrowser();
  }
}

main();
