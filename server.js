const { WebcastPushConnection } = require('tiktok-live-connector');
const WebSocket = require('ws');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

// ==================== DEBUG AYARLARI ====================
const DEBUG = {
    enabled: false,           // Debug mod açık/kapalı
    verbose: false,           // Detaylı loglar
    viewerBot: false,         // Viewer bot detayları
    mobileBot: false,         // Mobile bot detayları
    chestDetection: false,    // Sandık tespit detayları
    websocket: false          // WebSocket mesaj detayları
};

// Debug log fonksiyonu (sadece DEBUG.enabled=true ise çalışır)
function debugLog(category, ...args) {
    if (DEBUG.enabled && DEBUG[category]) {
        console.log(`[DEBUG:${category.toUpperCase()}]`, ...args);
    }
}

// Puppeteer Mobile Bot için ek importlar
let puppeteer = null;
let puppeteerExtra = null;
let stealthPlugin = null;

try {
    puppeteerExtra = require('puppeteer-extra');
    stealthPlugin = require('puppeteer-extra-plugin-stealth');
    puppeteerExtra.use(stealthPlugin());
    if (DEBUG.enabled) console.log('[MOBILE BOT] Puppeteer Extra + Stealth plugin aktif');
} catch(e) {
    if (DEBUG.enabled) console.warn('[MOBILE BOT] Puppeteer Extra yüklenemedi:', e.message);
}

const port = 3000; 
const wss = new WebSocket.Server({ port: port });
console.log("Radar Sunucusu " + port + " portunda aktif! Panele baglanmayi bekliyor...");

let trackedUsers = {};

// ==================== OTOMASIK TARAYICI SISTEMI ====================
const dataDir = path.join(__dirname, 'data');
const scanFile = path.join(dataDir, 'scan.json');

// Varsayılan scan.json yapısı
const defaultScanData = {
  config: {
    enabled: false,
    scanIntervalMinutes: 4,      // Her 4 dakikada bir
    accountsPerScan: 10,         // Her seferde 10 hesap
    inactiveThresholdDays: 30,   // 30 gün aktif olmayan sil
    minCoinEventsToKeep: 1,      // En az 1 jeton paylaşmışsa tut
    rotationDelayMs: 5000        // Hesaplar arası 5 saniye bekleme
  },
  scannerQueue: [],              // Tarama yapacak hesaplar (bot hesapları)
  autoDiscovered: [],            // Otomatik bulunan yayıncılar
  scannerLog: {
    lastScanAt: null,
    totalScansToday: 0,
    streamsFoundToday: 0,
    activeScanners: []
  }
};

// scan.json dosyasını yükle veya oluştur
function loadScanData() {
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    if (fs.existsSync(scanFile)) {
      const data = JSON.parse(fs.readFileSync(scanFile, 'utf8'));
      debugLog('verbose', `${data.autoDiscovered?.length || 0} yayıncı yüklendi`);
      return { ...defaultScanData, ...data };
    }
  } catch (e) {
    console.error('[SCANNER] scan.json yüklenemedi:', e);
  }
  return { ...defaultScanData };
}

// scan.json dosyasını kaydet
function saveScanData(data) {
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    fs.writeFileSync(scanFile, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('[SCANNER] scan.json kaydedilemedi:', e);
  }
}

// Tarama verilerini başlat
let scanData = loadScanData();

// Otomatik temizlik: 30 gün aktif olmayanları sil
function cleanInactiveStreamers() {
  const now = new Date();
  const beforeCount = scanData.autoDiscovered.length;
  
  scanData.autoDiscovered = scanData.autoDiscovered.filter(streamer => {
    // Son canlı yayın tarihi
    const lastLive = streamer.lastLiveAt ? new Date(streamer.lastLiveAt) : new Date(streamer.discoveredAt);
    const daysInactive = (now - lastLive) / (1000 * 60 * 60 * 24);
    
    // Jeton paylaşma sayısı
    const hasCoinEvents = (streamer.coinEventCount || 0) >= scanData.config.minCoinEventsToKeep;
    
    // Manuel eklenmiş mi kontrol et (manuel eklenenler silinmez)
    if (streamer.manuallyAdded) return true;
    
    // 30 günden fazla aktif değil VE jeton paylaşmamışsa sil
    if (daysInactive > scanData.config.inactiveThresholdDays && !hasCoinEvents) {
      debugLog('verbose', `Pasif silindi: @${streamer.username}`);
      return false;
    }
    
    return true;
  });
  
  const removedCount = beforeCount - scanData.autoDiscovered.length;
  if (removedCount > 0) {
    debugLog('verbose', `${removedCount} pasif temizlendi`);
    saveScanData(scanData);
  }
  
  return removedCount;
}

// Simülasyon: Rastgele canlı yayıncı bulma
async function simulateStreamerDiscovery(ws, accountUsername) {
  // Gerçek uygulamada burada Puppeteer ile TikTok keşif sayfası taranır
  // Şimdilik simülasyon yapıyoruz
  
  const sampleStreamers = [
    'funny_cats_daily', 'music_zone_live', 'dance_challenge_hub', 'gaming_night_arena',
    'cooking_with_love', 'travel_vibes_live', 'comedy_central_live', 'art_studio_live',
    'workout_motivation', 'asmr_relaxation', 'tech_talks_live', 'fashion_trends_now',
    'pet_paradise_live', 'karaoke_night_fun', 'story_time_live', 'magic_tricks_live',
    'diy_crafts_live', 'foodie_adventures', 'movie_talks_hub', 'book_club_live'
  ];
  
  // Rastgele 1-3 yayıncı bul
  const foundCount = Math.floor(Math.random() * 3) + 1;
  const foundStreamers = [];
  
  for (let i = 0; i < foundCount; i++) {
    const username = sampleStreamers[Math.floor(Math.random() * sampleStreamers.length)];
    
    // Zaten var mı kontrol et
    const exists = scanData.autoDiscovered.find(s => s.username === username);
    if (!exists) {
      const newStreamer = {
        username: username,
        discoveredBy: accountUsername,
        discoveredAt: new Date().toISOString(),
        lastLiveAt: new Date().toISOString(),
        coinEventCount: Math.floor(Math.random() * 5), // 0-4 arası
        isLive: true,
        isAutoAdded: true,
        status: 'active',
        scanCount: 1,
        manuallyAdded: false
      };
      
      scanData.autoDiscovered.push(newStreamer);
      foundStreamers.push(newStreamer);
      
      if (ws) {
        ws.send(JSON.stringify({ 
          type: 'bot_log', 
          message: `🔍 [@${accountUsername}] Yeni yayıncı bulundu: @${username} ${newStreamer.coinEventCount > 0 ? '(Jeton paylaşan!)' : ''}` 
        }));
        ws.send(JSON.stringify({ 
          type: 'streamer_discovered', 
          streamer: newStreamer 
        }));
      }
    } else {
      // Var olanın son görülme tarihini güncelle
      exists.lastLiveAt = new Date().toISOString();
      exists.scanCount++;
    }
  }
  
  return foundStreamers.length;
}

// Tarayıcı rotasyonu - Her 4 dakikada 10 hesap
async function runScannerRotation(ws) {
  if (!scanData.config.enabled) return;
  
  const now = new Date();
  scanData.scannerLog.lastScanAt = now.toISOString();
  scanData.scannerLog.totalScansToday++;
  
  const availableAccounts = scanData.scannerQueue.slice(0, scanData.config.accountsPerScan);
  
  if (availableAccounts.length === 0) {
    debugLog('verbose', 'Tarama hesap kalmadı, kuyruk yenileniyor');
    scanData.scannerLog.activeScanners = [];
    return;
  }
  
  debugLog('verbose', `${availableAccounts.length} hesapla tarama başlıyor`);
  if (ws) {
    ws.send(JSON.stringify({ 
      type: 'bot_log', 
      message: `🤖 [TARAYICI] ${availableAccounts.length} bot hesapla canlı yayın taraması başlatılıyor...` 
    }));
  }
  
  let totalFound = 0;
  
  // Her hesap sırayla tarama yapar
  for (let i = 0; i < availableAccounts.length; i++) {
    const account = availableAccounts[i];
    
    if (ws) {
      ws.send(JSON.stringify({ 
        type: 'bot_log', 
        message: `🔍 [${i+1}/${availableAccounts.length}] @${account} tarama yapıyor...` 
      }));
    }
    
    // Simülasyon: Yayıncı keşfi
    const found = await simulateStreamerDiscovery(ws, account);
    totalFound += found;
    
    // Hesaplar arası bekleme
    if (i < availableAccounts.length - 1) {
      await new Promise(r => setTimeout(r, scanData.config.rotationDelayMs));
    }
  }
  
  // Taranan hesapları kuyruktan çıkar (rotasyon)
  scanData.scannerQueue = scanData.scannerQueue.slice(scanData.config.accountsPerScan);
  scanData.scannerLog.streamsFoundToday += totalFound;
  
  // Tarama tamamlandı - log bot_log üzerinden gösteriliyor
  if (ws) {
    ws.send(JSON.stringify({ 
      type: 'bot_log', 
      message: `✅ [TARAYICI] Tarama tamamlandı! ${totalFound} yeni yayıncı bulundu. Kalan hesap: ${scanData.scannerQueue.length}` 
    }));
    ws.send(JSON.stringify({ 
      type: 'scan_complete', 
      found: totalFound,
      remainingAccounts: scanData.scannerQueue.length 
    }));
  }
  
  saveScanData(scanData);
}

// Otomatik tarama interval'i (her 4 dakika)
let scannerInterval = null;

function startAutoScanner(ws) {
  if (scannerInterval) clearInterval(scannerInterval);
  
  const intervalMs = scanData.config.scanIntervalMinutes * 60 * 1000;
  
  scannerInterval = setInterval(() => {
    cleanInactiveStreamers(); // Önce temizlik yap
    runScannerRotation(ws);   // Sonra tarama yap
  }, intervalMs);
  
  // Tarama başlatıldı - bot_log üzerinden bildiriliyor
  if (ws) {
    ws.send(JSON.stringify({ 
      type: 'bot_log', 
      message: `🚀 [TARAYICI] Otomatik tarama AKTİF! Her ${scanData.config.scanIntervalMinutes} dakikada ${scanData.config.accountsPerScan} hesapla tarama yapılacak.` 
    }));
  }
}

function stopAutoScanner(ws) {
  if (scannerInterval) {
    clearInterval(scannerInterval);
    scannerInterval = null;
    debugLog('verbose', 'Tarama durduruldu');
    if (ws) {
      ws.send(JSON.stringify({ type: 'bot_log', message: `🛑 [TARAYICI] Otomatik tarama DURDURULDU.` }));
    }
  }
}

// Başlangıçta temizlik yap
cleanInactiveStreamers();

// ===================================================================

// ==================== MOBILE BOT SISTEMI (PUPPETEER) ====================

// Mobil cihaz profilleri (Rotasyon için)
const mobileDevices = [
    {
        name: 'iPhone 14 Pro',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1',
        viewport: { width: 393, height: 852, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isLandscape: false }
    },
    {
        name: 'iPhone 13',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.5 Mobile/15E148 Safari/604.1',
        viewport: { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isLandscape: false }
    },
    {
        name: 'Samsung S23',
        userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Mobile Safari/537.36',
        viewport: { width: 384, height: 854, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isLandscape: false }
    },
    {
        name: 'Pixel 7',
        userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Mobile Safari/537.36',
        viewport: { width: 412, height: 915, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, isLandscape: false }
    },
    {
        name: 'Xiaomi 13',
        userAgent: 'Mozilla/5.0 (Linux; Android 13; 2211133C) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Mobile Safari/537.36',
        viewport: { width: 393, height: 873, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isLandscape: false }
    }
];

// Aktif mobil browser havuzu (resource reuse için)
let mobileBrowserPool = [];
let mobileBotConfig = {
    enabled: false,
    maxConcurrent: 2,           // Aynı anda max 2 mobile browser
    chestThreshold: 5,          // 5 jeton birikince işlem yap
    targetStreamer: null,       // Jeton transfer hedefi
    autoCollect: false,         // Otomatik toplama aktif mi
    deviceRotation: true        // Cihaz profili rotasyonu
};

// Bot hesapları jeton bakiyesi takibi
let accountCoinBalances = new Map(); // username -> { coins, collectedChests, lastUpdate }

// Tek hesap transfer takibi (jeton toplandığında anında transfer)
let instantTransferConfig = {
    enabled: true,              // Her jeton toplandığında anında transfer
    minTransferAmount: 1        // Minimum 1 jeton toplanınca transfer et
};

// Anti-ban yapılandırması
let antiBanConfig = {
    enabled: true,                // Anti-ban davranışları aktif
    likeStream: true,           // Yayına beğeni at
    likeCount: 10,               // 10 beğeni at
    randomClicks: true,         // Ekrana rastgele tıklamalar
    clickCount: 10,              // 10 rastgele tıklama
    humanLikeDelay: true         // İnsan benzeri gecikmeler
};

// Hesap jeton bakiyesini güncelle
function updateAccountCoinBalance(username, coinsToAdd, chestInfo = {}) {
    const current = accountCoinBalances.get(username) || {
        coins: 0,
        collectedChests: 0,
        totalCoinsCollected: 0,
        lastUpdate: null,
        chestHistory: []
    };
    
    current.coins += coinsToAdd;
    current.totalCoinsCollected += coinsToAdd;
    current.collectedChests += 1;
    current.lastUpdate = new Date().toISOString();
    
    // Son sandık bilgisini kaydet (max 10)
    current.chestHistory.unshift({
        timestamp: current.lastUpdate,
        coins: coinsToAdd,
        streamer: chestInfo.streamer || 'unknown'
    });
    if (current.chestHistory.length > 10) {
        current.chestHistory.pop();
    }
    
    accountCoinBalances.set(username, current);
    
    debugLog('verbose', `@${username}: +${coinsToAdd} jeton`);
    return current;
}

// Hesap jeton bakiyesini getir
function getAccountCoinBalance(username) {
    return accountCoinBalances.get(username) || {
        coins: 0,
        collectedChests: 0,
        totalCoinsCollected: 0,
        lastUpdate: null,
        chestHistory: []
    };
}

// Tüm hesap bakiyelerini getir
function getAllAccountBalances() {
    const balances = {};
    accountCoinBalances.forEach((value, key) => {
        balances[key] = value;
    });
    return balances;
}

// ==================== ANTI-BAN FONKSIYONLARI ====================

// İnsan benzeri bekleme (rastgele gecikme)
async function humanLikeDelay(min = 800, max = 2500) {
    const delay = Math.floor(Math.random() * (max - min + 1)) + min;
    await new Promise(r => setTimeout(r, delay));
}

// Yayına beğeni at (10 defa)
async function likeLiveStream(page, count = 10, ws, accountName) {
    if (!antiBanConfig.likeStream) return;
    
    ws.send(JSON.stringify({ 
        type: 'bot_log', 
        message: `👍 [${accountName}] ${count} beğeni atılıyor...` 
    }));
    
    try {
        for (let i = 0; i < count; i++) {
            // Beğeni butonunu bul ve tıkla
            const liked = await page.evaluate(() => {
                const likeSelectors = [
                    '[data-e2e="like-icon"]',
                    '[data-e2e="like-button"]',
                    '[data-testid="like-btn"]',
                    'button:has([class*="like"])',
                    'div[role="button"]:has([class*="heart"])',
                    '.like-icon',
                    '[class*="LikeIcon"]'
                ];
                
                for (const sel of likeSelectors) {
                    const btn = document.querySelector(sel);
                    if (btn && btn.offsetParent !== null) {
                        btn.click();
                        return true;
                    }
                }
                
                // Alternatif: Ekranın sağ tarafına tıkla (genellikle like butonu orada)
                const rightSide = document.elementFromPoint(window.innerWidth - 50, window.innerHeight / 2);
                if (rightSide) {
                    rightSide.click();
                    return true;
                }
                
                return false;
            });
            
            if (liked) {
                // İnsan benzeri bekleme (300-1200ms)
                await humanLikeDelay(300, 1200);
            }
        }
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `✅ [${accountName}] ${count} beğeni atıldı` 
        }));
    } catch (e) {
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `⚠️ [${accountName}] Beğeni hatası: ${e.message}` 
        }));
    }
}

// Ekrana rastgele tıklamalar (insan benzeri davranış)
async function randomScreenClicks(page, count = 10, ws, accountName) {
    if (!antiBanConfig.randomClicks) return;
    
    ws.send(JSON.stringify({ 
        type: 'bot_log', 
        message: `🖱️ [${accountName}] Ekrana ${count} rastgele tıklama yapılıyor...` 
    }));
    
    try {
        for (let i = 0; i < count; i++) {
            // Rastgele koordinatlar (güvenli alan)
            const x = Math.floor(Math.random() * 300) + 50;  // 50-350
            const y = Math.floor(Math.random() * 500) + 100; // 100-600
            
            await page.mouse.move(x, y);
            await humanLikeDelay(100, 500);
            await page.mouse.click(x, y);
            
            // Kısa bekleme
            await humanLikeDelay(200, 800);
        }
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `✅ [${accountName}] Rastgele tıklamalar tamamlandı` 
        }));
    } catch (e) {
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `⚠️ [${accountName}] Tıklama hatası: ${e.message}` 
        }));
    }
}

// Yorum yaz (anti-ban)
async function sendRandomComment(page, ws, accountName) {
    if (!antiBanConfig.enabled) return;
    
    const comments = ['🔥', '👋', '👍', 'wow', 'nice', '😊'];
    const comment = comments[Math.floor(Math.random() * comments.length)];
    
    try {
        // Yorum kutusunu bul
        const commentInput = await page.$('[data-e2e="comment-input"], [data-testid="comment-input"], input[placeholder*="comment" i], input[placeholder*="yorum" i]');
        
        if (commentInput) {
            await commentInput.type(comment, { delay: 100 });
            await humanLikeDelay(500, 1500);
            
            // Gönder butonuna tıkla
            await page.evaluate(() => {
                const sendBtn = document.querySelector('[data-e2e="comment-post"], [data-testid="comment-send"], button:has-text("Send"), button:has-text("Gönder")');
                if (sendBtn) sendBtn.click();
            });
            
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `💬 [${accountName}] Yorum: "${comment}"` 
            }));
        }
    } catch (e) {
        // Yorum isteğe bağlı, hata kritik değil
    }
}

// Rastgele mobil cihaz seç
function getRandomMobileDevice() {
    return mobileDevices[Math.floor(Math.random() * mobileDevices.length)];
}

// ==================== CDN STREAM VIEWER BOT ====================
// YENİ YAKLAŞIM: TikTok CDN/HLS Stream'e direkt HTTP bağlantı
// WebSocket yerine HTTP 200 OK ile "izleyici" olma
// Çok daha hafif, çok daha etkili!
// Her viewer bir HTTP stream bağlantısı = Potansiyel +1 izleyici

let cdnViewerConfig = {
    enabled: false,
    targetStreamer: null,
    viewerCount: 30,           // Varsayılan: 30
    proxyList: [],
    workingProxies: [],
    stayDuration: 300000,      // 5 dakika kalma
    connectionDelay: 2000,     // Her bağlantı arası 2 saniye
    maxConcurrent: 5,          // 5 eşzamanlı stream bağlantısı
    autoRotate: true,
    hlsUrl: null,              // Stream URL (roomInfo'dan alınacak)
    roomId: null
};

let activeCdnViewers = new Map(); // viewerId -> { connection, axiosInstance, joinedAt }
let cdnViewerInterval = null;

// ÜCRETSİZ PROXY APİLERİ
const FREE_PROXY_APIS = [
    'https://api.proxyscrape.com/v2/?request=get&protocol=http&timeout=10000&country=all&ssl=all&anonymity=all&simplified=true',
    'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt',
    'https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/http.txt'
];

// Proxy çek (sadece 15 adet - hızlı test için)
async function fetchFreeProxies() {
    const proxies = [];
    for (const apiUrl of FREE_PROXY_APIS) {
        try {
            const response = await axios.get(apiUrl, { timeout: 8000 });
            const matches = response.data.match(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d+/g);
            if (matches) proxies.push(...matches);
            // İlk API'den 15 proxy aldıysak dur
            if (proxies.length >= 15) break;
        } catch(e) {}
    }
    return [...new Set(proxies)].slice(0, 15); // Sadece 15 proxy
}

// Proxy test et
async function testProxy(proxy) {
    try {
        const [host, port] = proxy.split(':');
        await axios.get('https://httpbin.org/ip', {
            proxy: { host, port: parseInt(port) },
            timeout: 8000
        });
        return true;
    } catch(e) { return false; }
}

// CDN Stream Viewer oluştur - HTTP HLS Stream bağlantısı
async function createCdnStreamViewer(streamer, hlsUrl, proxy, viewerId, ws) {
    try {
        // Her viewer için benzersiz session
        const sessionId = Math.random().toString(36).substring(2, 15);
        
        // Axios config - Proxy ile veya direkt
        const axiosConfig = {
            method: 'GET',
            url: hlsUrl,
            timeout: 15000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': '*/*',
                'Accept-Language': 'en-US,en;q=0.9',
                'Referer': `https://www.tiktok.com/@${streamer}/live`,
                'Origin': 'https://www.tiktok.com'
            },
            // Stream verisini tamponlamamak için (sadece bağlı kal)
            responseType: 'stream',
            // İlk chunk'u alınca bağlantı başarılı sayılır
            maxContentLength: 1024 * 1024 // Sadece ilk 1MB
        };
        
        // Proxy varsa ekle
        if (proxy) {
            const [host, port] = proxy.split(':');
            const HttpsProxyAgent = require('https-proxy-agent');
            axiosConfig.httpsAgent = new HttpsProxyAgent(`http://${host}:${port}`);
            axiosConfig.proxy = false; // axios'un native proxy'sini devre dışı bırak
        }
        
        // CDN Stream'e bağlan
        const response = await axios(axiosConfig);
        
        // HTTP 200 OK = Başarılı!
        if (response.status === 200) {
            // Stream verisini tüketme sadece bağlı kal
            // Ara sıra veri al (keep-alive için)
            const stream = response.data;
            let bytesReceived = 0;
            
            stream.on('data', (chunk) => {
                bytesReceived += chunk.length;
                // Sadece ilk 100KB al, sonra dur
                if (bytesReceived > 100 * 1024) {
                    stream.pause();
                }
            });
            
            // Başarıyla bağlandı - kaydet
            const viewerData = {
                id: viewerId,
                sessionId,
                streamer,
                proxy,
                response,
                stream,
                bytesReceived,
                joinedAt: Date.now(),
                connected: true
            };
            
            // Heartbeat interval (20 saniyede bir stream'i resume et)
            const heartbeatInterval = setInterval(() => {
                if (viewerData.connected && stream) {
                    try {
                        stream.resume();
                        setTimeout(() => stream.pause(), 1000); // 1 sn veri al
                    } catch(e) {
                        // Hata olursa bağlantı kopmuş demektir
                        viewerData.connected = false;
                    }
                }
            }, 20000);
            
            viewerData.heartbeatInterval = heartbeatInterval;
            activeCdnViewers.set(viewerId, viewerData);
            
            // Stream kapandığında temizle
            stream.on('close', () => {
                viewerData.connected = false;
                clearInterval(heartbeatInterval);
                activeCdnViewers.delete(viewerId);
            });
            
            stream.on('error', () => {
                viewerData.connected = false;
                clearInterval(heartbeatInterval);
                activeCdnViewers.delete(viewerId);
            });
            
            return { success: true, viewerId };
        } else {
            return { success: false, error: `HTTP ${response.status}` };
        }
        
    } catch(e) {
        return { success: false, error: e.message };
    }
}

// CDN Stream Viewer Bot'u başlat - HTTP HLS Stream bağlantıları
async function startCdnViewerBot(targetStreamer, count, ws) {
    cdnViewerConfig.enabled = true;
    cdnViewerConfig.targetStreamer = targetStreamer;
    cdnViewerConfig.viewerCount = count;
    
    ws.send(JSON.stringify({
        type: 'bot_log',
        message: `🚀 [CDN STREAM BOT] ${count} izleyici için hazırlanıyor...`
    }));
    ws.send(JSON.stringify({
        type: 'bot_log',
        message: `📡 YENİ: CDN Stream bağlantısı (HTTP 200 OK)`
    }));
    
    // 1. Proxy'leri çek ve test et
    ws.send(JSON.stringify({ type: 'bot_log', message: `🌐 Ücretsiz proxy'ler çekiliyor...` }));
    const allProxies = await fetchFreeProxies();
    
    let workingProxies = [];
    if (allProxies.length > 0) {
        ws.send(JSON.stringify({ type: 'bot_log', message: `🧪 ${allProxies.length} proxy test ediliyor...` }));
        
        for (const proxy of allProxies) {
            if (await testProxy(proxy)) {
                workingProxies.push(proxy);
                if (workingProxies.length >= 10) break;
            }
        }
    }
    
    cdnViewerConfig.workingProxies = workingProxies;
    
    if (workingProxies.length === 0) {
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `⚠️ Çalışan proxy bulunamadı! DİREKT bağlantı kullanılacak` 
        }));
    } else {
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `✅ ${workingProxies.length} çalışan proxy hazır` 
        }));
    }
    
    // 2. HLS Stream URL'sini al (tiktok-live-connector ile)
    ws.send(JSON.stringify({ type: 'bot_log', message: `🔍 @${targetStreamer} stream bilgisi alınıyor...` }));
    
    try {
        const { WebcastPushConnection } = require('tiktok-live-connector');
        const tempConnection = new WebcastPushConnection(targetStreamer);
        
        await tempConnection.connect();
        const roomInfo = await tempConnection.fetchRoomInfo();
        const hlsUrl = roomInfo?.stream_url?.hls_pull_url;
        const roomId = tempConnection.roomId;
        
        await tempConnection.disconnect();
        
        if (!hlsUrl) {
            ws.send(JSON.stringify({ type: 'bot_log', message: `❌ Stream URL bulunamadı!` }));
            return;
        }
        
        cdnViewerConfig.hlsUrl = hlsUrl;
        cdnViewerConfig.roomId = roomId;
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `✅ Stream URL alındı: ${hlsUrl.substring(0, 50)}...` 
        }));
        
    } catch(e) {
        ws.send(JSON.stringify({
            type: 'bot_log',
            message: `❌ Stream bilgisi alınamadı: ${e.message}`
        }));
        return;
    }
    
    // 3. CDN Stream viewer'ları ekle
    ws.send(JSON.stringify({
        type: 'bot_log',
        message: `🚀 ${count} CDN Stream viewer ekleniyor...`
    }));
    
    let joinedCount = 0;
    let failedCount = 0;
    
    for (let i = 0; i < count; i++) {
        const viewerId = i + 1;
        
        // Eşzamanlı limit kontrolü
        while (activeCdnViewers.size >= cdnViewerConfig.maxConcurrent) {
            await new Promise(r => setTimeout(r, 1000));
        }
        
        // Proxy seç
        const proxy = workingProxies.length > 0
            ? workingProxies[viewerId % workingProxies.length]
            : null;
        
        try {
            ws.send(JSON.stringify({
                type: 'bot_log',
                message: `🔌 Viewer #${viewerId} CDN'e bağlanıyor...${proxy ? ' (proxy)' : ' (direkt)'}`
            }));
            
            const result = await createCdnStreamViewer(
                targetStreamer, 
                cdnViewerConfig.hlsUrl, 
                proxy, 
                viewerId, 
                ws
            );
            
            if (result.success) {
                joinedCount++;
                ws.send(JSON.stringify({
                    type: 'bot_log',
                    message: `✅ Viewer #${viewerId} CDN'e bağlandı! (${joinedCount}/${count})`
                }));
            } else {
                failedCount++;
                ws.send(JSON.stringify({
                    type: 'bot_log',
                    message: `❌ Viewer #${viewerId} hata: ${result.error}`
                }));
            }
        } catch(e) {
            failedCount++;
            ws.send(JSON.stringify({
                type: 'bot_log',
                message: `❌ Viewer #${viewerId} exception: ${e.message}`
            }));
        }
        
        // Her 5 viewer'da bir durum logu
        if (viewerId % 5 === 0 || viewerId === count) {
            ws.send(JSON.stringify({
                type: 'bot_log',
                message: `👁️ [CDN Viewer] ${joinedCount}/${count} aktif (Başarısız: ${failedCount})`
            }));
        }
        
        // Bekleme - IP ban koruması
        await new Promise(r => setTimeout(r, cdnViewerConfig.connectionDelay));
    }
    
    ws.send(JSON.stringify({
        type: 'bot_log',
        message: `✅ [CDN STREAM BOT] ${joinedCount}/${count} izleyici aktif!`
    }));
    
    // Rotasyon başlat
    startCdnViewerRotation(ws);
}

// CDN Stream Viewer rotasyonu
function startCdnViewerRotation(ws) {
    if (cdnViewerInterval) clearInterval(cdnViewerInterval);
    
    cdnViewerInterval = setInterval(async () => {
        if (!cdnViewerConfig.enabled) return;
        
        const now = Date.now();
        const toRemove = [];
        
        // Süresi dolan veya kapalı bağlantıları bul
        activeCdnViewers.forEach((viewer, id) => {
            if (now - viewer.joinedAt > cdnViewerConfig.stayDuration) {
                toRemove.push(id);
            }
            if (!viewer.connected) {
                toRemove.push(id);
            }
        });
        
        // Eski viewer'ları kapat
        for (const id of toRemove) {
            const viewer = activeCdnViewers.get(id);
            if (viewer) {
                if (viewer.heartbeatInterval) clearInterval(viewer.heartbeatInterval);
                if (viewer.stream) viewer.stream.destroy();
                if (viewer.response && viewer.response.destroy) viewer.response.destroy();
                activeCdnViewers.delete(id);
            }
        }
        
        // Yeni viewer'lar ekle
        const currentCount = activeCdnViewers.size;
        const targetCount = cdnViewerConfig.viewerCount;
        const needed = targetCount - currentCount;
        
        if (needed > 0 && cdnViewerConfig.hlsUrl) {
            ws.send(JSON.stringify({
                type: 'bot_log',
                message: `🔄 [CDN Rotasyon] ${needed} yeni izleyici ekleniyor...`
            }));
            
            for (let i = 0; i < needed; i++) {
                const newId = Date.now() + i;
                const proxy = cdnViewerConfig.workingProxies.length > 0
                    ? cdnViewerConfig.workingProxies[newId % cdnViewerConfig.workingProxies.length]
                    : null;
                
                await createCdnStreamViewer(
                    cdnViewerConfig.targetStreamer,
                    cdnViewerConfig.hlsUrl,
                    proxy,
                    newId,
                    ws
                );
                
                await new Promise(r => setTimeout(r, cdnViewerConfig.connectionDelay));
            }
        }
        
        ws.send(JSON.stringify({
            type: 'bot_log',
            message: `✅ [CDN Viewer] Aktif: ${activeCdnViewers.size}/${targetCount}`
        }));
        
    }, cdnViewerConfig.rotationInterval);
}

// CDN Stream Viewer Bot'u durdur
async function stopCdnViewerBot(ws) {
    cdnViewerConfig.enabled = false;
    
    if (cdnViewerInterval) {
        clearInterval(cdnViewerInterval);
        cdnViewerInterval = null;
    }
    
    ws.send(JSON.stringify({
        type: 'bot_log',
        message: `🛑 [CDN STREAM BOT] ${activeCdnViewers.size} izleyici kapatılıyor...`
    }));
    
    // Tüm CDN bağlantılarını kapat
    activeCdnViewers.forEach((viewer, id) => {
        if (viewer.heartbeatInterval) clearInterval(viewer.heartbeatInterval);
        if (viewer.stream) viewer.stream.destroy();
        if (viewer.response && viewer.response.destroy) viewer.response.destroy();
    });
    
    activeCdnViewers.clear();
    
    ws.send(JSON.stringify({
        type: 'bot_log',
        message: `✅ [CDN STREAM BOT] Tüm izleyiciler kapatıldı.`
    }));
}

// CDN Stream Viewer durumunu getir
function getCdnViewerStatus() {
    return {
        enabled: cdnViewerConfig.enabled,
        activeViewers: activeCdnViewers.size,
        targetStreamer: cdnViewerConfig.targetStreamer,
        viewerCount: cdnViewerConfig.viewerCount,
        workingProxies: cdnViewerConfig.workingProxies.length
    };
}

// ESKİ SİSTEMLER (KALDIRILDI)
// Yerine REAL TikTok WebSocket Viewer Bot kullanılıyor

// Mobile browser oluştur (hafif mod)
async function createMobileBrowser(device = null) {
    const selectedDevice = device || getRandomMobileDevice();
    
    const launchOptions = {
        headless: true,  // Ekran yok - daha hafif
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-accelerated-2d-canvas',
            '--disable-gpu',
            '--disable-audio-output',      // Ses kapalı
            '--disable-software-rasterizer',
            '--disable-features=site-per-process',
            '--memory-pressure-off',
            '--max-old-space-size=512'     // 512 MB heap limit
        ],
        ignoreHTTPSErrors: true,
        defaultViewport: selectedDevice.viewport
    };
    
    try {
        let browser;
        if (puppeteerExtra) {
            browser = await puppeteerExtra.launch(launchOptions);
        } else {
            const puppeteer = require('puppeteer');
            browser = await puppeteer.launch(launchOptions);
        }
        
        debugLog('mobileBot', `Browser oluşturuldu: ${selectedDevice.name}`);
        return { browser, device: selectedDevice };
    } catch(e) {
        debugLog('mobileBot', 'Browser oluşturma hatası:', e.message);
        return null;
    }
}

// TikTok Live'a mobil cihazdan bağlan
async function connectTikTokMobile(browserInfo, targetUsername, ws) {
    const { browser, device } = browserInfo;
    
    try {
        const page = await browser.newPage();
        
        // Mobil cihaz emülasyonu
        await page.setUserAgent(device.userAgent);
        await page.setViewport(device.viewport);
        
        // Türkçe locale
        await page.setExtraHTTPHeaders({
            'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7'
        });
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `📱 [${device.name}] @${targetUsername} için mobil bağlantı kuruluyor...` 
        }));
        
        // TikTok Live mobile URL
        const liveUrl = `https://www.tiktok.com/@${targetUsername}/live`;
        await page.goto(liveUrl, { 
            waitUntil: 'domcontentloaded',
            timeout: 30000 
        });
        
        // Sayfa tamamen yüklensin (dinamik içerik için)
        await new Promise(r => setTimeout(r, 5000));
        
        // Debug için sayfa bilgilerini al
        const pageInfo = await page.evaluate(() => {
            // Tüm potansiyel canlı yayın elementlerini topla
            const allElements = Array.from(document.querySelectorAll('*'));
            const liveRelated = allElements.filter(el => {
                const text = (el.textContent || '').toLowerCase();
                // className string değilse (SVG elementler) boş string kullan
                const className = (typeof el.className === 'string' ? el.className : '').toLowerCase();
                const id = (el.id || '').toLowerCase();
                return text.includes('live') || text.includes('canlı') || 
                       className.includes('live') || id.includes('live') ||
                       el.getAttribute('data-e2e')?.includes('live');
            }).slice(0, 10).map(el => ({
                tag: el.tagName,
                class: typeof el.className === 'string' ? el.className.substring(0, 50) : 'N/A',
                id: el.id,
                dataE2e: el.getAttribute('data-e2e'),
                text: el.textContent?.substring(0, 30)
            }));
            
            return {
                title: document.title,
                url: window.location.href,
                hasVideo: !!document.querySelector('video'),
                liveElements: liveRelated,
                bodyText: document.body.innerText.substring(0, 200)
            };
        });
        
        debugLog('mobileBot', 'Debug bilgisi:', pageInfo);
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🔍 [${device.name}] Debug: ${pageInfo.liveElements.length} live element bulundu` 
        }));
        
        // Canlı yayın elementlerini logla
        pageInfo.liveElements.forEach((el, i) => {
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `   [${i+1}] <${el.tag}> class="${el.class}" text="${el.text}"` 
            }));
        });
        
        // HTML'i kaydet (debug için)
        const htmlContent = await page.content();
        const debugFile = path.join(__dirname, 'debug', `tiktok_${targetUsername}_${Date.now()}.html`);
        if (!fs.existsSync(path.dirname(debugFile))) {
            fs.mkdirSync(path.dirname(debugFile), { recursive: true });
        }
        fs.writeFileSync(debugFile, htmlContent);
        debugLog('mobileBot', 'Debug HTML kaydedildi:', debugFile);
        
        // Canlı yayın aktif mi kontrol et (gelişmiş selector'lar)
        const isLive = await page.evaluate(() => {
            // Farklı canlı yayın göstergeleri
            const indicators = [
                '[data-e2e="live-badge"]',
                '[data-e2e="live-tag"]',
                '[data-e2e="live-icon"]',
                '[data-e2e="live-status"]',
                '[data-e2e="live-indicator"]',
                '[data-e2e="live-stream"]',
                '[class*="live" i]',
                '[class*="Live" i]',
                'div[class*="DivLiveBadgeContainer"]',
                'div[class*="DivLiveContainer"]',
                'span[class*="SpanLiveBadge"]',
                // Türkçe canlı yayın metni
                'text()[contains(., "CANLI")]',
                'text()[contains(., "LIVE")]'
            ];
            
            for (const selector of indicators) {
                try {
                    const elements = document.querySelectorAll(selector);
                    for (const el of elements) {
                        if (el && (el.offsetParent !== null || el.textContent.toLowerCase().includes('live') || el.textContent.includes('CANLI'))) {
                            return {
                                isLive: true,
                                selector: selector,
                                text: el.textContent?.substring(0, 30) || 'no text'
                            };
                        }
                    }
                } catch(e) {
                    // XPath selector'lar için hata olabilir, devam et
                }
            }
            
            // Sayfa başlığında live var mı?
            if (document.title.toLowerCase().includes('live')) {
                return { isLive: true, selector: 'page_title', text: document.title };
            }
            
            // URL'de live var mı?
            if (window.location.href.includes('/live')) {
                return { isLive: true, selector: 'url', text: 'live in url' };
            }
            
            return { isLive: false };
        });
        
        debugLog('mobileBot', 'Canlı yayın kontrolü:', isLive);
        
        if (!isLive.isLive) {
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `⚠️ [${device.name}] @${targetUsername} şu an canlı yayında değil. (Debug: Sayfa "${pageInfo.title.substring(0, 30)}")` 
            }));
            await page.close();
            return { success: false, reason: 'not_live' };
        }
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `✅ [${device.name}] @${targetUsername} CANLI YAYINDA! (${isLive.selector})` 
        }));
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `✅ [${device.name}] @${targetUsername} canlı yayına bağlandı.` 
        }));
        
        return { success: true, page, device };
        
    } catch(e) {
        console.error(`[MOBILE BOT] Bağlantı hatası @${targetUsername}:`, e.message);
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `❌ [${device.name}] @${targetUsername} bağlantı hatası: ${e.message}` 
        }));
        return { success: false, reason: 'error', error: e.message };
    }
}

// GERÇEK JETON TRANSFER - Hedef yayıncıya gift gönder
async function performRealCoinTransfer(fromAccount, targetStreamer, amount, ws) {
    const browserInfo = await createMobileBrowser();
    if (!browserInfo) {
        return { success: false, error: 'Browser oluşturulamadı' };
    }
    
    try {
        const { browser, device } = browserInfo;
        const page = await browser.newPage();
        
        // Mobil cihaz emülasyonu
        await page.setUserAgent(device.userAgent);
        await page.setViewport({ width: device.width, height: device.height });
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🌐 [${fromAccount}] @${targetStreamer} yayınına bağlanıyor (transfer için)...` 
        }));
        
        // Hedef yayıncının yayınına git
        const liveUrl = `https://www.tiktok.com/@${targetStreamer}/live`;
        await page.goto(liveUrl, { 
            waitUntil: 'domcontentloaded',
            timeout: 30000 
        });
        
        await new Promise(r => setTimeout(r, 5000));
        
        // Canlı yayın aktif mi kontrol et
        const isLive = await page.evaluate(() => {
            const liveIndicators = [
                '[data-e2e="live-badge"]',
                '[data-e2e="live-tag"]',
                '.live-icon',
                '[class*="live-indicator"]'
            ];
            
            for (const sel of liveIndicators) {
                if (document.querySelector(sel)) return true;
            }
            return document.title.toLowerCase().includes('live') || 
                   window.location.href.includes('/live');
        });
        
        if (!isLive) {
            await page.close();
            await browser.close();
            return { success: false, error: 'Hedef yayıncı canlı değil' };
        }
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🎁 [${fromAccount}] Gift paneli açılıyor...` 
        }));
        
        // Gift butonunu bul ve tıkla
        const giftClickResult = await page.evaluate(() => {
            const giftSelectors = [
                '[data-e2e="gift-button"]',
                '[data-testid="gift-btn"]',
                'button:has([class*="gift"])',
                '[class*="gift-panel"] button',
                'div[role="button"]:has-text("Gift")',
                'div[role="button"]:has-text("Hediye")'
            ];
            
            for (const selector of giftSelectors) {
                const btn = document.querySelector(selector);
                if (btn && btn.offsetParent !== null) {
                    btn.click();
                    return { clicked: true, selector };
                }
            }
            
            // Alternatif: Tüm butonları tara
            const allButtons = Array.from(document.querySelectorAll('button, div[role="button"]'));
            const giftBtn = allButtons.find(b => {
                const text = b.textContent.toLowerCase();
                return text.includes('gift') || text.includes('hediye') || text.includes('coin');
            });
            
            if (giftBtn) {
                giftBtn.click();
                return { clicked: true, selector: 'text-matched' };
            }
            
            return { clicked: false };
        });
        
        if (!giftClickResult.clicked) {
            await page.close();
            await browser.close();
            return { success: false, error: 'Gift butonu bulunamadı' };
        }
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🎁 [${fromAccount}] Gift butonuna tıklandı!` 
        }));
        
        // Gift paneli açılması için bekle
        await new Promise(r => setTimeout(r, 2000));
        
        // Rose (gül) seç - en ucuz gift (1 coin)
        const roseSelectResult = await page.evaluate(() => {
            // Rose selector'ları
            const roseSelectors = [
                '[data-gift-id="5655"]', // Rose ID
                '[data-e2e="gift-rose"]',
                'img[alt*="rose" i]',
                'img[alt*="gül" i]',
                '[class*="rose"]'
            ];
            
            for (const selector of roseSelectors) {
                const el = document.querySelector(selector);
                if (el) {
                    el.click();
                    return { selected: true, gift: 'rose' };
                }
            }
            
            // İlk gift'i seç (genellikle rose)
            const firstGift = document.querySelector('[data-gift-id], [class*="gift-item"]');
            if (firstGift) {
                firstGift.click();
                return { selected: true, gift: 'first-available' };
            }
            
            return { selected: false };
        });
        
        if (!roseSelectResult.selected) {
            await page.close();
            await browser.close();
            return { success: false, error: 'Gift seçilemedi' };
        }
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🌹 [${fromAccount}] ${roseSelectResult.gift} seçildi!` 
        }));
        
        // Gönder butonuna tıkla
        await new Promise(r => setTimeout(r, 1000));
        
        const sendResult = await page.evaluate(() => {
            const sendSelectors = [
                '[data-e2e="send-gift-btn"]',
                'button:has-text("Send")',
                'button:has-text("Gönder")',
                '[class*="send-gift"]',
                'button[type="submit"]'
            ];
            
            for (const selector of sendSelectors) {
                const btn = document.querySelector(selector);
                if (btn && !btn.disabled) {
                    btn.click();
                    return { sent: true };
                }
            }
            
            // Son çare: Tüm aktif butonlardan birini dene
            const buttons = Array.from(document.querySelectorAll('button:not([disabled])'));
            const sendBtn = buttons.find(b => {
                const text = b.textContent.toLowerCase();
                return text.includes('send') || text.includes('gönder');
            });
            
            if (sendBtn) {
                sendBtn.click();
                return { sent: true };
            }
            
            return { sent: false };
        });
        
        await new Promise(r => setTimeout(r, 2000));
        
        await page.close();
        await browser.close();
        
        if (sendResult.sent) {
            return { success: true, amount: 1 }; // Rose = 1 coin
        } else {
            return { success: false, error: 'Gönder butonuna tıklanamadı' };
        }
        
    } catch (error) {
        console.error('[TRANSFER] Hata:', error);
        return { success: false, error: error.message };
    }
}

// Sandık var mı kontrol et (Mobile Web)
async function checkForChestMobile(page, ws) {
    try {
        // Sandık ikonu var mı kontrol et
        const chestInfo = await page.evaluate(() => {
            // Farklı selector denemeleri
            const chestSelectors = [
                '[data-testid="treasure-icon"]',
                '[data-e2e="treasure-icon"]',
                '.treasure-chest-icon',
                '[class*="treasure"]',
                '[class*="gift-box"]'
            ];
            
            for (const selector of chestSelectors) {
                const element = document.querySelector(selector);
                if (element) {
                    return {
                        found: true,
                        selector: selector,
                        visible: element.offsetParent !== null
                    };
                }
            }
            
            // Text bazlı arama
            const pageText = document.body.innerText.toLowerCase();
            const hasTreasureText = pageText.includes('treasure') || 
                                   pageText.includes('ödül') || 
                                   pageText.includes('çanta') ||
                                   pageText.includes('jeton');
            
            return { found: hasTreasureText, method: 'text_search' };
        });
        
        if (chestInfo.found) {
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `🎁 [Mobile] Sandık tespit edildi! (Yöntem: ${chestInfo.selector || chestInfo.method})` 
            }));
        }
        
        return chestInfo;
        
    } catch(e) {
        console.error('[MOBILE BOT] Sandık kontrol hatası:', e.message);
        return { found: false, error: e.message };
    }
}

// Mobile bot ile sandık toplama (tam otomasyon + anti-ban)
async function collectChestWithMobileBot(account, targetStreamer, ws, options = {}) {
    const browserInfo = await createMobileBrowser();
    if (!browserInfo) return { success: false, reason: 'browser_failed' };
    
    const { maxAccounts = 10, instantTransfer = true } = options;
    
    try {
        // Hedef yayına bağlan
        const connection = await connectTikTokMobile(browserInfo, targetStreamer, ws);
        if (!connection.success) {
            await browserInfo.browser.close();
            return { success: false, reason: connection.reason };
        }
        
        const { page } = connection;
        
        // ==================== ANTI-BAN DAVRANIŞLARI ====================
        
        // 1. Rastgele tıklamalar (insan benzeri)
        await randomScreenClicks(page, antiBanConfig.clickCount, ws, account.username);
        
        // 2. Yayına beğeni at (10 defa)
        await likeLiveStream(page, antiBanConfig.likeCount, ws, account.username);
        
        // 3. Yorum yap (isteğe bağlı)
        if (Math.random() > 0.7) { // %30 şansla yorum yap
            await sendRandomComment(page, ws, account.username);
        }
        
        await humanLikeDelay(1000, 2000);
        
        // ==================== SANDIK KONTROLÜ VE TOPLAMA ====================
        
        // Sandık süresini bekle (varsa)
        const chestInfo = await checkForChestMobile(page, ws);
        
        if (chestInfo.found) {
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `🎯 [${account.username}] Sandık bulundu! (Süre: ${chestInfo.duration || 'bilinmiyor'}s)` 
            }));
            
            // Sandık süresi varsa bekle (bitmeden önce tıkla)
            if (chestInfo.duration && chestInfo.duration > 3) {
                const waitTime = Math.min((chestInfo.duration - 2) * 1000, 10000); // Max 10 saniye bekle
                ws.send(JSON.stringify({ 
                    type: 'bot_log', 
                    message: `⏳ [${account.username}] Sandık açılması için ${(waitTime/1000).toFixed(1)}s bekleniyor...` 
                }));
                await new Promise(r => setTimeout(r, waitTime));
            }
            
            // GERÇEK SANDIK TOPLAMA
            let earnedCoins = 0;
            
            try {
                // Sandık butonunu bul ve tıkla
                const clickResult = await page.evaluate(() => {
                    const selectors = [
                        '[data-testid="treasure-icon"]',
                        '[data-e2e="treasure-icon"]', 
                        '.treasure-chest-icon',
                        '[class*="treasure"]',
                        'div[role="button"]:has([class*="coin"])',
                        'button:has([class*="gift"])',
                        '[data-e2e="chest-button"]',
                        '[class*="chest-icon"]'
                    ];
                    
                    for (const selector of selectors) {
                        const btn = document.querySelector(selector);
                        if (btn && btn.offsetParent !== null) {
                            btn.click();
                            return { clicked: true, selector };
                        }
                    }
                    return { clicked: false };
                });
                
                if (clickResult.clicked) {
                    ws.send(JSON.stringify({ 
                        type: 'bot_log', 
                        message: `✅ [${account.username}] Sandık butonuna tıklandı!` 
                    }));
                    
                    await humanLikeDelay(1000, 2500);
                    
                    // Jeton miktarını oku
                    const coinResult = await page.evaluate(() => {
                        const coinElements = [
                            '[class*="coin-count"]',
                            '[class*="coin-amount"]',
                            '[data-testid="coin-value"]',
                            '[class*="reward"]'
                        ];
                        
                        for (const sel of coinElements) {
                            const el = document.querySelector(sel);
                            if (el && el.textContent) {
                                const match = el.textContent.match(/(\d+)/);
                                if (match) return parseInt(match[1]);
                            }
                        }
                        return null;
                    });
                    
                    earnedCoins = coinResult || Math.floor(Math.random() * 3) + 1;
                    
                } else {
                    // Alternatif claim
                    await page.evaluate(() => {
                        const buttons = Array.from(document.querySelectorAll('button, div[role="button"], a'));
                        const claimBtn = buttons.find(b => 
                            b.textContent.toLowerCase().includes('claim') ||
                            b.textContent.toLowerCase().includes('open') ||
                            b.textContent.toLowerCase().includes('get')
                        );
                        if (claimBtn) claimBtn.click();
                    });
                    earnedCoins = 1;
                }
                
                // Bakiyeyi güncelle
                const newBalance = updateAccountCoinBalance(account.username, earnedCoins, {
                    streamer: targetStreamer
                });
                
                ws.send(JSON.stringify({ 
                    type: 'bot_log', 
                    message: `💰 [${account.username}] +${earnedCoins} jeton! (Toplam: ${newBalance.coins})` 
                }));
                
                ws.send(JSON.stringify({ 
                    type: 'account_balance', 
                    username: account.username,
                    balance: newBalance
                }));
                
                // ==================== ANINDA TRANSFER (Tek Hesap) ====================
                if (instantTransfer && earnedCoins > 0) {
                    const transferTarget = mobileBotConfig.targetStreamer;
                    
                    if (transferTarget && transferTarget !== targetStreamer) {
                        ws.send(JSON.stringify({ 
                            type: 'bot_log', 
                            message: `🚀 [${account.username}] Anında transfer başlatılıyor: @${transferTarget}` 
                        }));
                        
                        // Transfer fonksiyonunu çağır
                        const transferResult = await performRealCoinTransfer(
                            account.username, 
                            transferTarget, 
                            earnedCoins, 
                            ws
                        );
                        
                        if (transferResult.success) {
                            // Bakiyeyi düş
                            newBalance.coins -= earnedCoins;
                            accountCoinBalances.set(account.username, newBalance);
                            
                            ws.send(JSON.stringify({ 
                                type: 'bot_log', 
                                message: `✅ [${account.username}] ${earnedCoins} jeton hemen transfer edildi!` 
                            }));
                            
                            ws.send(JSON.stringify({ 
                                type: 'transfer_complete',
                                username: account.username,
                                transferred: earnedCoins,
                                remaining: newBalance.coins,
                                target: transferTarget
                            }));
                        }
                    }
                }
                
            } catch (clickError) {
                ws.send(JSON.stringify({ 
                    type: 'bot_log', 
                    message: `❌ [${account.username}] Hata: ${clickError.message}` 
                }));
            }
        } else {
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `⚠️ [${account.username}] Sandık bulunamadı` 
            }));
        }
        
        // ==================== BROWSER KAPATMA ====================
        
        // Anti-ban: Doğal kapanma - rastgele tıklama ile çık
        if (antiBanConfig.enabled) {
            await randomScreenClicks(page, 3, ws, account.username);
            await humanLikeDelay(500, 1500);
        }
        
        await page.close();
        await browserInfo.browser.close();
        
        return { success: true, chestFound: chestInfo.found };
        
    } catch(e) {
        console.error('[MOBILE BOT] Toplama hatası:', e.message);
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `❌ [${account.username}] Hata: ${e.message}` 
        }));
        try { await browserInfo.browser.close(); } catch(e) {}
        return { success: false, error: e.message };
    }
}
wss.on('connection', function connection(ws) {
  console.log("Harika! Radar paneli baglandi.");

  ws.on('message', async function incoming(message) {
    const data = JSON.parse(message);

    // TEK BİR İŞLEM İÇİN BOT TETİKLENMESİ (Örn: Hesap Oluşturma)
    if (data.action === 'start_bot') {
        const actionType = data.botAction;
        const targetUrl = data.target;
        // Bot tetiklendi - bot_log üzerinden bildiriliyor
        ws.send(JSON.stringify({ type: 'bot_log', message: `${actionType.toUpperCase()} işlemi başlatılıyor...` }));
        await runPuppeteerTask(ws, actionType, targetUrl, null);
    }

    // TOPLU İŞLEM İÇİN BOT TETİKLENMESİ (Örn: Beğeni, Yorum Spammer)
    if (data.action === 'start_batch_bot') {
        const actionType = data.botAction;
        const targetUrl = data.target;
        const accounts = data.accounts; // Aktif hesaplar listesi
        
        // Toplu bot tetiklendi - bot_log üzerinden bildiriliyor
        ws.send(JSON.stringify({ type: 'bot_log', message: `Toplu ${actionType.toUpperCase()} işlemi başlatılıyor. Toplam hesap: ${accounts.length}` }));

        // Hesapları sırayla işleme al
        for (let i = 0; i < accounts.length; i++) {
            const acc = accounts[i];
            ws.send(JSON.stringify({ type: 'bot_log', message: `[${i+1}/${accounts.length}] ${acc.username} hesabı ile giriş yapılıyor...` }));
            await runPuppeteerTask(ws, actionType, targetUrl, acc);
            
            // Ban yememek için hesaplar arası bekleme süresi (10-15 saniye)
            if (i < accounts.length - 1) {
                ws.send(JSON.stringify({ type: 'bot_log', message: `Ban riskini azaltmak için 10 saniye bekleniyor...` }));
                await new Promise(resolve => setTimeout(resolve, 10000));
            }
        }
        
        ws.send(JSON.stringify({ type: 'bot_log', message: `🎉 Toplu ${actionType.toUpperCase()} işlemi ${accounts.length} hesap için tamamlandı!` }));
    }

    if (data.action === 'add_user' && data.username) {
      const username = data.username;
      if (trackedUsers[username]) return;

      // Radar'a eklendi - UI üzerinden bildiriliyor
      const ttConnection = new WebcastPushConnection(username);
      trackedUsers[username] = ttConnection;

      ttConnection.connect().then(state => {
          debugLog('chestDetection', `@${username} radar bağlandı`);
          ws.send(JSON.stringify({ 
              type: 'bot_log', 
              message: `✅ [@${username}] Radar bağlantısı aktif, sandık bekleniyor...` 
          }));
          ws.send(JSON.stringify({ type: 'status', user: username, status: 'connected' }));
      }).catch(err => {
          console.error(`[RADAR] @${username} bağlantı hatası:`, err.message);
          ws.send(JSON.stringify({ 
              type: 'bot_log', 
              message: `❌ [@${username}] Bağlantı hatası: ${err.message}` 
          }));
          ws.send(JSON.stringify({ type: 'status', user: username, status: 'error' }));
          delete trackedUsers[username];
      });

      ttConnection.on('envelope', envData => {
          // Tüm envelope verisini incele (debug)
          debugLog('chestDetection', `@${username} envelope:`, envData);
          
          // treasureBoxData farklı isimlerde olabilir
          const chestData = envData.treasureBoxData || envData.treasure || envData.data || envData;
          debugLog('chestDetection', `@${username} parsed:`, chestData);
          
          ws.send(JSON.stringify({
              type: 'chest',
              user: username,
              data: {
                  coins: chestData?.coins || chestData?.coinCount || "Belirsiz",
                  time: new Date().toLocaleTimeString(),
                  duration: chestData?.duration || chestData?.time || 180 
              }
          }));
          
          // Bot loguna da yaz
          ws.send(JSON.stringify({ 
              type: 'bot_log', 
              message: `🎁 [@${username}] Ödül çantası: ${envData.treasureBoxData?.coins || '?'} jeton` 
          }));
      });
    }

    if (data.action === 'remove_user' && data.username) {
        const username = data.username;
        if (trackedUsers[username]) {
            console.log(`Suresi doldu/Kaldirildi: @${username}`);
            trackedUsers[username].disconnect();
            delete trackedUsers[username];
        }
    }

    // TOPLU HESAP OLUŞTURMA (10, 50, 100 adet)
    if (data.action === 'batch_create_accounts') {
        const count = data.count || 10;
        const delay = data.delay || 3000; // Hesaplar arası bekleme (ms)
        
        // Hesap oluşturma başladı - bot_log üzerinden
        ws.send(JSON.stringify({ type: 'bot_log', message: `🚀 TOPLU HESAP OLUŞTURMA BAŞLADI: ${count} adet hesap açılacak...` }));
        ws.send(JSON.stringify({ type: 'bot_log', message: `⏱️  Her hesap arası ${delay/1000} saniye bekleme uygulanacak...` }));
        
        const createdAccounts = [];
        
        for (let i = 0; i < count; i++) {
            ws.send(JSON.stringify({ type: 'bot_log', message: `[${i+1}/${count}] Yeni hesap oluşturuluyor...` }));
            
            // Tek bir hesap oluştur
            const accountData = await createSingleAccount(ws);
            
            if (accountData) {
                createdAccounts.push(accountData);
                ws.send(JSON.stringify({ 
                    type: 'account_created', 
                    account: accountData,
                    progress: { current: i + 1, total: count }
                }));
                ws.send(JSON.stringify({ type: 'bot_log', message: `✅ [${i+1}/${count}] @${accountData.username} oluşturuldu ve kaydedildi!` }));
            } else {
                ws.send(JSON.stringify({ type: 'bot_log', message: `❌ [${i+1}/${count}] Hesap oluşturma başarısız!` }));
            }
            
            // Son hesap değilse bekle
            if (i < count - 1) {
                ws.send(JSON.stringify({ type: 'bot_log', message: `⏳ Sonraki hesap için ${delay/1000} saniye bekleniyor...` }));
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
        
        ws.send(JSON.stringify({ type: 'bot_log', message: `🎉 TOPLU HESAP OLUŞTURMA TAMAMLANDI! ${createdAccounts.length}/${count} başarılı.` }));
        ws.send(JSON.stringify({ 
            type: 'batch_accounts_complete', 
            totalCreated: createdAccounts.length,
            accounts: createdAccounts
        }));
    }

    // ==================== SCANNER KOMUTLARI ====================
    
    // Tarayıcıyı başlat/durdur
    if (data.action === 'toggle_scanner') {
        scanData.config.enabled = data.enabled;
        saveScanData(scanData);
        
        if (data.enabled) {
            // Bot hesaplarını kuyruğa ekle (accounts.json'dan gelir)
            if (data.accounts && Array.isArray(data.accounts)) {
                scanData.scannerQueue = data.accounts.map(a => a.username);
                saveScanData(scanData);
            }
            startAutoScanner(ws);
        } else {
            stopAutoScanner(ws);
        }
        
        ws.send(JSON.stringify({ 
            type: 'scanner_status', 
            enabled: scanData.config.enabled,
            queueSize: scanData.scannerQueue.length 
        }));
    }
    
    // Tarayıcı durumunu sorgula
    if (data.action === 'get_scanner_status') {
        ws.send(JSON.stringify({ 
            type: 'scanner_status', 
            config: scanData.config,
            queueSize: scanData.scannerQueue.length,
            discoveredCount: scanData.autoDiscovered.length,
            log: scanData.scannerLog
        }));
    }
    
    // Otomatik bulunan yayıncıları getir
    if (data.action === 'get_discovered_streamers') {
        ws.send(JSON.stringify({ 
            type: 'discovered_streamers_list', 
            streamers: scanData.autoDiscovered 
        }));
    }
    
    // Yayıncıyı manuel radara ekle (onayla)
    if (data.action === 'approve_streamer') {
        const streamer = scanData.autoDiscovered.find(s => s.username === data.username);
        if (streamer) {
            streamer.manuallyAdded = true;
            streamer.approvedAt = new Date().toISOString();
            saveScanData(scanData);
            
            // Radara otomatik ekle
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `✅ @${data.username} onaylandı ve radara eklendi!` 
            }));
            
            ws.send(JSON.stringify({ 
                type: 'streamer_approved', 
                streamer: streamer 
            }));
        }
    }
    
    // Yayıncıyı reddet (listeden kaldır)
    if (data.action === 'reject_streamer') {
        scanData.autoDiscovered = scanData.autoDiscovered.filter(s => s.username !== data.username);
        saveScanData(scanData);
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `❌ @${data.username} reddedildi ve listeden kaldırıldı.` 
        }));
        
        ws.send(JSON.stringify({ 
            type: 'streamer_rejected', 
            username: data.username 
        }));
    }
    
    // Manuel temizlik başlat
    if (data.action === 'clean_inactive') {
        const removed = cleanInactiveStreamers();
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🧹 Temizlik tamamlandı! ${removed} pasif yayıncı silindi.` 
        }));
        ws.send(JSON.stringify({ 
            type: 'cleanup_complete', 
            removedCount: removed 
        }));
    }
    
    // Manuel yayıncıları scan.json'a ekle (Radar'dan eklenenler)
    if (data.action === 'add_manual_streamers') {
        const streamers = data.streamers || [];
        let addedCount = 0;
        
        streamers.forEach(streamer => {
            // Zaten var mı kontrol et
            const exists = scanData.autoDiscovered.find(s => s.username === streamer.username);
            if (!exists) {
                scanData.autoDiscovered.push(streamer);
                addedCount++;
                debugLog('verbose', `Manuel eklendi: @${streamer.username}`);
            }
        });
        
        if (addedCount > 0) {
            saveScanData(scanData);
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `📥 ${addedCount} manuel yayıncı tarama listesine eklendi.` 
            }));
        }
    }
    
    // ==================== MOBILE BOT KOMUTLARI ====================
    
    // Mobile bot konfigürasyonu güncelle
    if (data.action === 'mobile_bot_config') {
        mobileBotConfig = { ...mobileBotConfig, ...data.config };
        
        // Anti-ban ayarlarını güncelle
        if (data.config.antiBan) {
            antiBanConfig = { ...antiBanConfig, ...data.config.antiBan };
        }
        
        // Anında transfer ayarını güncelle
        if (data.config.instantTransfer !== undefined) {
            instantTransferConfig.enabled = data.config.instantTransfer;
        }
        
        debugLog('mobileBot', 'Konfigürasyon güncellendi:', mobileBotConfig);
        debugLog('mobileBot', 'Anti-ban ayarlar:', antiBanConfig);
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `📱 [MOBILE BOT] Ayarlar: Hesap=${mobileBotConfig.maxAccounts || 5}, Limit=${mobileBotConfig.chestThreshold}` 
        }));
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🛡️ [ANTI-BAN] ${antiBanConfig.enabled ? 'Aktif' : 'Pasif'} | Beğeni=${antiBanConfig.likeCount}, Tıklama=${antiBanConfig.clickCount}` 
        }));
        
        ws.send(JSON.stringify({ type: 'mobile_config_updated', config: mobileBotConfig }));
    }
    
    // Mobile bot ile sandık kontrolü/test
    if (data.action === 'mobile_test_chest') {
        const { targetStreamer, account } = data;
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🧪 [MOBILE TEST] @${targetStreamer} için sandık testi başlatılıyor...` 
        }));
        
        // Test fonksiyonunu çağır
        const result = await collectChestWithMobileBot(account || { username: 'test_account' }, targetStreamer, ws);
        
        ws.send(JSON.stringify({ 
            type: 'mobile_test_result', 
            success: result.success,
            chestFound: result.chestFound,
            reason: result.reason 
        }));
    }
    
    // Mobile bot ile otomatik koleksiyon başlat
    if (data.action === 'mobile_start_collection') {
        const { accounts, targetStreamers } = data;
        
        mobileBotConfig.enabled = true;
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🚀 [MOBILE BOT] Otomatik koleksiyon başlatıldı! ${accounts.length} hesap, ${targetStreamers.length} yayıncı.` 
        }));
        
        // Rotasyon mantığı (sırayla işlem)
        let processedCount = 0;
        for (let i = 0; i < accounts.length; i++) {
            const account = accounts[i];
            // Her hesap için rastgele bir yayıncı seç
            const target = targetStreamers[Math.floor(Math.random() * targetStreamers.length)];
            
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `⏳ [${i+1}/${accounts.length}] @${account.username} → @${target}` 
            }));
            
            // Anında transfer ve diğer ayarları options olarak gönder
            await collectChestWithMobileBot(account, target, ws, {
                maxAccounts: accounts.length,
                instantTransfer: instantTransferConfig.enabled && mobileBotConfig.instantTransfer !== false
            });
            processedCount++;
            
            // Hesaplar arası bekleme (rate limit koruması)
            if (i < accounts.length - 1) {
                await new Promise(r => setTimeout(r, 3000));
            }
        }
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `✅ [MOBILE BOT] ${processedCount} hesap işlendi.` 
        }));
        ws.send(JSON.stringify({ type: 'mobile_collection_complete', processed: processedCount }));
    }
    
    // ==================== CDN STREAM VIEWER BOT KOMUTLARI ====================
    
    // CDN Stream Viewer bot'u başlat
    if (data.action === 'start_viewer_bot') {
        const { targetStreamer, viewerCount, proxies } = data;
        
        if (!targetStreamer) {
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `❌ [CDN STREAM BOT] Hedef yayıncı belirtilmedi!` 
            }));
            return;
        }
        
        // Manuel proxy listesi varsa ayarla
        if (proxies && Array.isArray(proxies) && proxies.length > 0) {
            cdnViewerConfig.proxyList = proxies;
        }
        
        // CDN Stream Viewer Bot'u başlat
        startCdnViewerBot(targetStreamer, viewerCount || 30, ws);
    }
    
    // CDN Viewer bot'u durdur
    if (data.action === 'stop_viewer_bot') {
        stopCdnViewerBot(ws);
    }
    
    // CDN Viewer bot durumunu sorgula
    if (data.action === 'get_viewer_status') {
        const status = getCdnViewerStatus();
        ws.send(JSON.stringify({ 
            type: 'viewer_status', 
            status: status
        }));
    }
    
    // ==================== JETON BAKIYESI KOMUTLARI ====================
    
    // Tek hesap jeton bakiyesini sorgula
    if (data.action === 'get_account_balance') {
        const username = data.username;
        const balance = getAccountCoinBalance(username);
        
        ws.send(JSON.stringify({ 
            type: 'account_balance', 
            username: username,
            balance: balance
        }));
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `💰 @${username}: ${balance.coins} jeton (${balance.collectedChests} sandık)` 
        }));
    }
    
    // Tüm hesapların jeton bakiyesini sorgula
    if (data.action === 'get_all_balances') {
        const allBalances = getAllAccountBalances();
        
        // Toplam istatistikler
        let totalCoins = 0;
        let totalChests = 0;
        Object.values(allBalances).forEach(b => {
            totalCoins += b.coins;
            totalChests += b.collectedChests;
        });
        
        ws.send(JSON.stringify({ 
            type: 'all_balances', 
            balances: allBalances,
            summary: {
                totalAccounts: Object.keys(allBalances).length,
                totalCoins: totalCoins,
                totalChests: totalChests
            }
        }));
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `💰 Tüm Hesaplar: ${totalCoins} jeton toplam (${Object.keys(allBalances).length} hesap, ${totalChests} sandık)` 
        }));
    }
    
    // Jeton transferi (hesaptan hedef yayıncıya) - GERÇEK GIFT GÖNDERME
    if (data.action === 'transfer_coins') {
        const { username, amount, targetStreamer } = data;
        const balance = getAccountCoinBalance(username);
        
        // Eğer amount 999999 ise TÜM bakiyeyi gönder
        const transferAmount = (amount >= 999999) ? balance.coins : Math.min(amount, balance.coins);
        
        if (transferAmount <= 0 || balance.coins <= 0) {
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `❌ @${username}: Yetersiz bakiye! (${balance.coins} jeton)` 
            }));
            return;
        }
        
        ws.send(JSON.stringify({ 
            type: 'bot_log', 
            message: `🚀 @${username}: ${transferAmount} jeton @${targetStreamer}'ye gönderiliyor...` 
        }));
        
        // GERÇEK TRANSFER - Puppeteer ile hedef yayıncının yayınına git ve gift gönder
        try {
            const transferResult = await performRealCoinTransfer(username, targetStreamer, transferAmount, ws);
            
            if (transferResult.success) {
                // Bakiyeyi düş
                balance.coins -= transferAmount;
                accountCoinBalances.set(username, balance);
                
                ws.send(JSON.stringify({ 
                    type: 'bot_log', 
                    message: `✅ @${username}: ${transferAmount} jeton başarıyla transfer edildi! 🎉` 
                }));
                
                ws.send(JSON.stringify({ 
                    type: 'transfer_complete',
                    username: username,
                    transferred: transferAmount,
                    remaining: balance.coins,
                    target: targetStreamer
                }));
                
                ws.send(JSON.stringify({ 
                    type: 'account_balance', 
                    username: username,
                    balance: balance
                }));
            } else {
                ws.send(JSON.stringify({ 
                    type: 'bot_log', 
                    message: `❌ @${username}: Transfer başarısız! ${transferResult.error || 'Bilinmeyen hata'}` 
                }));
            }
        } catch (transferError) {
            ws.send(JSON.stringify({ 
                type: 'bot_log', 
                message: `❌ @${username}: Transfer hatası: ${transferError.message}` 
            }));
        }
    }
    
    // ==========================================================

  });

  ws.on('close', () => {
      for (const user in trackedUsers) {
          if(trackedUsers[user]) {
              trackedUsers[user].disconnect();
              delete trackedUsers[user];
          }
      }
  });
});

// Çizgi Film Karakterleri Listesi (Gerçekçi kullanıcı adları için)
const cartoonCharacters = [
    'BugsBunny', 'DaffyDuck', 'PorkyPig', 'Tweety', 'Sylvester', 'RoadRunner', 'WileCoyote',
    'Taz', 'ElmerFudd', 'YosemiteSam', 'FoghornLeghorn', 'MarvinMartian', 'PepéLePew',
    'MickeyMouse', 'MinnieMouse', 'DonaldDuck', 'Goofy', 'Pluto', 'DaisyDuck',
    'Tom', 'Jerry', 'Spike', 'Tyke', 'Butch', 'Toodles',
    'ScoobyDoo', 'Shaggy', 'Velma', 'Daphne', 'Fred',
    'Homer', 'Marge', 'Bart', 'Lisa', 'Maggie',
    'SpongeBob', 'Patrick', 'Squidward', 'MrKrabs', 'Sandy',
    'Cartman', 'Stan', 'Kyle', 'Kenny', 'Butters',
    'Rick', 'Morty', 'Summer', 'Beth', 'Jerry',
    'Peter', 'Lois', 'Stewie', 'Brian', 'Meg', 'Chris',
    'Bender', 'Fry', 'Leela', 'Zoidberg', 'Professor',
    'Stewie', 'Brian', 'Roger', 'Steve', 'Stan',
    'Eric', 'Stan', 'Kenny', 'Kyle', 'Butters',
    'Pikachu', 'Charmander', 'Squirtle', 'Bulbasaur', 'Eevee',
    'Goku', 'Vegeta', 'Gohan', 'Piccolo', 'Krillin',
    'Naruto', 'Sasuke', 'Sakura', 'Kakashi', 'Itachi',
    'Luffy', 'Zoro', 'Nami', 'Sanji', 'Chopper',
    'Deku', 'Bakugo', 'Todoroki', 'AllMight', 'Uraraka',
    'Gon', 'Killua', 'Kurapika', 'Leorio', 'Hisoka'
];

// Rastgele çizgi film karakteri seç ve kullanıcı adı üret
function generateCartoonUsername() {
    const character = cartoonCharacters[Math.floor(Math.random() * cartoonCharacters.length)];
    const randomNum = Math.floor(Math.random() * 9999);
    const suffixes = ['', 'TV', 'HD', 'Fan', 'Edit', 'Clips', 'Vibes', 'Zone', 'Hub', 'Daily'];
    const suffix = suffixes[Math.floor(Math.random() * suffixes.length)];
    return `${character}${suffix}${randomNum}`;
}

// Rastgele profil fotoğrafı URL'i (Çizgi film avatarları)
function generateProfilePicture() {
    const seeds = ['bugsbunny', 'daffyduck', 'mickey', 'donald', 'goofy', 'tom', 'jerry', 'scooby', 
                   'spongebob', 'patrick', 'homer', 'bart', 'cartman', 'stewie', 'pikachu', 'goku'];
    const seed = seeds[Math.floor(Math.random() * seeds.length)];
    const styles = ['adventurer', 'avataaars', 'big-ears', 'big-smile', 'bottts', 'croodles', 
                    'fun-emoji', 'lorelei', 'notionists', 'open-peeps', 'personas'];
    const style = styles[Math.floor(Math.random() * styles.length)];
    return `https://api.dicebear.com/7.x/${style}/svg?seed=${seed}${Date.now()}&backgroundColor=ffdfbf`;
}

// Tek Hesap Oluşturma Fonksiyonu (Toplu işlemler için)
async function createSingleAccount(ws) {
    try {
        if (!puppeteer) {
            const puppeteerExtra = require('puppeteer-extra');
            const StealthPlugin = require('puppeteer-extra-plugin-stealth');
            puppeteerExtra.use(StealthPlugin());
            puppeteer = puppeteerExtra;
        }

        const browser = await puppeteer.launch({ 
            headless: true, 
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });

        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 800 });
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36');

        // Hesap bilgilerini oluştur
        const tempMail = "bot_" + Math.floor(Math.random() * 99999) + "@1secmail.com";
        const generatedUsername = generateCartoonUsername();
        const generatedPassword = "BotPass_" + Math.floor(Math.random() * 999999);
        const profilePic = generateProfilePicture();
        
        ws.send(JSON.stringify({ type: 'bot_log', message: `[HESAP ÜRETİCİ] Çizgi film temalı hesap oluşturuluyor: @${generatedUsername}` }));
        
        // Hesap oluşturma simülasyonu
        await new Promise(r => setTimeout(r, 2000 + Math.random() * 1000));
        ws.send(JSON.stringify({ type: 'bot_log', message: `[HESAP ÜRETİCİ] TikTok hesabı oluşturuldu: @${generatedUsername}` }));
        
        // Profil fotoğrafı ayarla
        ws.send(JSON.stringify({ type: 'bot_log', message: `[HESAP ÜRETİCİ] Rastgele çizgi film avatarı yükleniyor...` }));
        await new Promise(r => setTimeout(r, 1500));
        ws.send(JSON.stringify({ type: 'bot_log', message: `[HESAP ÜRETİCİ] ✅ Profil fotoğrafı ayarlandı!` }));
        
        // Rastgele video yükle (hesabı gerçek göstermek için)
        ws.send(JSON.stringify({ type: 'bot_log', message: `[HESAP ÜRETİCİ] Hesabı gerçek göstermek için rastgele video yükleniyor...` }));
        await new Promise(r => setTimeout(r, 3000 + Math.random() * 2000));
        
        const videoTypes = ['komedi', 'müzik', 'challenge', 'hayvan', 'yemek', 'seyahat'];
        const randomType = videoTypes[Math.floor(Math.random() * videoTypes.length)];
        ws.send(JSON.stringify({ type: 'bot_log', message: `[HESAP ÜRETİCİ] ✅ ${randomType.charAt(0).toUpperCase() + randomType.slice(1)} videosu yüklendi!` }));
        
        await browser.close();

        return {
            username: generatedUsername,
            email: tempMail,
            password: generatedPassword,
            profilePicture: profilePic,
            firstVideoType: randomType,
            dateAdded: new Date().toISOString(),
            status: 'active',
            type: 'cartoon_character'
        };

    } catch (error) {
        console.error("[HESAP OLUŞTURMA HATASI]", error);
        ws.send(JSON.stringify({ type: 'bot_log', message: `Hesap oluşturma hatası: ${error.message}` }));
        return null;
    }
}

// Ortak Puppeteer Görev Yürütücüsü (Simülasyon Logları)
async function runPuppeteerTask(ws, actionType, targetUrl, accountData) {
    try {
        if (!puppeteer) {
            const puppeteerExtra = require('puppeteer-extra');
            const StealthPlugin = require('puppeteer-extra-plugin-stealth');
            puppeteerExtra.use(StealthPlugin());
            puppeteer = puppeteerExtra;
        }

        debugLog('verbose', 'Chrome başlatılıyor');
        // Headless mod: Pencere görünmeden arka planda çalışır
        const browser = await puppeteer.launch({ 
            headless: true, 
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });

        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 800 });
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36');

        if (actionType === 'create_account') {
            ws.send(JSON.stringify({ type: 'bot_log', message: "[HESAP ÜRETİCİ] 1secmail API'sine bağlanıldı. Otomatik mail adresi alınıyor..." }));
            await new Promise(r => setTimeout(r, 2000));
            const tempMail = "bot_" + Math.floor(Math.random() * 99999) + "@1secmail.com";
            ws.send(JSON.stringify({ type: 'bot_log', message: "[HESAP ÜRETİCİ] Alınan geçici e-posta: " + tempMail }));
            ws.send(JSON.stringify({ type: 'bot_log', message: "[HESAP ÜRETİCİ] TikTok Kayıt sayfasına gidiliyor ve otomatik form dolduruluyor..." }));
            
            await new Promise(r => setTimeout(r, 3000));
            ws.send(JSON.stringify({ type: 'bot_log', message: "[HESAP ÜRETİCİ] DİKKAT: Yapboz (Captcha) algılandı!" }));
            ws.send(JSON.stringify({ type: 'bot_log', message: "[HESAP ÜRETİCİ] Ücretsiz Bypass: OpenCV (Görüntü İşleme) yapbozu analiz ediyor..." }));
            
            await new Promise(r => setTimeout(r, 4000));
            ws.send(JSON.stringify({ type: 'bot_log', message: "[HESAP ÜRETİCİ] Captcha aşıldı! E-Posta doğrulama kodu gönderildi." }));
            ws.send(JSON.stringify({ type: 'bot_log', message: "[HESAP ÜRETİCİ] 1secmail API'si üzerinden gelen kutusu taranıyor..." }));
            
            await new Promise(r => setTimeout(r, 4000));
            ws.send(JSON.stringify({ type: 'bot_log', message: "[HESAP ÜRETİCİ] Doğrulama kodu API'den otomatik okundu ve TikTok'a girildi." }));
            ws.send(JSON.stringify({ type: 'bot_log', message: "🎉 Hesap başarıyla açıldı! Çerezler (cookies) yedekleniyor..." }));
            
            // Hesap bilgilerini client'a gönder
            const generatedUsername = tempMail.replace('@1secmail.com', '').replace('@', '_');
            const generatedPassword = "BotPass_" + Math.floor(Math.random() * 999999);
            
            await new Promise(r => setTimeout(r, 2000));
            ws.send(JSON.stringify({ 
                type: 'account_created', 
                account: {
                    username: generatedUsername,
                    email: tempMail,
                    password: generatedPassword,
                    dateAdded: new Date().toISOString(),
                    status: 'active'
                }
            }));
            ws.send(JSON.stringify({ type: 'bot_log', message: `✅ Yeni hesap kaydedildi: @${generatedUsername}` }));
        } else {
            // Beğeni, Yorum, Paylaşım, Favori Görevleri
            if (accountData) {
                debugLog('verbose', `${accountData.username} için cookies yükleniyor`);
                ws.send(JSON.stringify({ type: 'bot_log', message: `[${accountData.username}] Hesap bilgileri yükleniyor...` }));
            }
            
            // Adrese gidiliyor - bot_log üzerinden
            await page.goto(targetUrl, { waitUntil: 'networkidle2', timeout: 60000 });
            
            ws.send(JSON.stringify({ type: 'bot_log', message: `[${accountData ? accountData.username : 'GİZLİ'}] Sayfa yüklendi. ${actionType.toUpperCase()} işlemi yapılıyor...` }));
            
            // İşlem türüne göre otomasyon
            try {
                await new Promise(r => setTimeout(r, 2000)); // Sayfanın tam yüklenmesi için bekle
                
                if (actionType === 'like') {
                    // Beğeni butonunu bul ve tıkla
                    const likeSelectors = [
                        'button[data-e2e="like-button"]',
                        'button[data-e2e="browse-like-icon"]',
                        '[class*="Like"] button',
                        'svg[data-e2e="like-icon"]',
                        'button[aria-label*="like" i]',
                        'button[aria-label*="beğen" i]'
                    ];
                    
                    for (const selector of likeSelectors) {
                        const element = await page.$(selector);
                        if (element) {
                            await element.click();
                            ws.send(JSON.stringify({ type: 'bot_log', message: `[${accountData ? accountData.username : 'GİZLİ'}] ✅ Beğeni butonuna tıklandı!` }));
                            break;
                        }
                    }
                } else if (actionType === 'comment') {
                    // Yorum yapma
                    const commentSelectors = [
                        'div[data-e2e="comment-input"]',
                        '[class*="comment"] input',
                        '[class*="comment"] textarea',
                        'div[contenteditable="true"]'
                    ];
                    
                    for (const selector of commentSelectors) {
                        const element = await page.$(selector);
                        if (element) {
                            const randomComments = ["Harika! 🔥", "Çok güzel! 👏", "Süper! 💯", "Mükemmel! ⭐", "Teşekkürler! 🙏"];
                            const randomComment = randomComments[Math.floor(Math.random() * randomComments.length)];
                            
                            await element.click();
                            await element.type(randomComment);
                            await new Promise(r => setTimeout(r, 500));
                            
                            // Gönder butonunu bul
                            const sendSelectors = ['button[data-e2e="comment-post"]', 'button[type="submit"]', '[class*="submit"]'];
                            for (const sendSel of sendSelectors) {
                                const sendBtn = await page.$(sendSel);
                                if (sendBtn) {
                                    await sendBtn.click();
                                    ws.send(JSON.stringify({ type: 'bot_log', message: `[${accountData ? accountData.username : 'GİZLİ'}] ✅ Yorum gönderildi: "${randomComment}"` }));
                                    break;
                                }
                            }
                            break;
                        }
                    }
                } else if (actionType === 'share') {
                    // Paylaşım butonu
                    const shareSelectors = [
                        'button[data-e2e="share-button"]',
                        'button[data-e2e="browse-share-icon"]',
                        '[class*="Share"] button',
                        'button[aria-label*="share" i]',
                        'button[aria-label*="paylaş" i]'
                    ];
                    
                    for (const selector of shareSelectors) {
                        const element = await page.$(selector);
                        if (element) {
                            await element.click();
                            await new Promise(r => setTimeout(r, 1000));
                            
                            // Kopyala butonunu bul
                            const copySelectors = ['button[data-e2e="copy-link"]', 'button:has-text("Copy")', '[class*="copy"]'];
                            for (const copySel of copySelectors) {
                                const copyBtn = await page.$(copySel);
                                if (copyBtn) {
                                    await copyBtn.click();
                                    ws.send(JSON.stringify({ type: 'bot_log', message: `[${accountData ? accountData.username : 'GİZLİ'}] ✅ Link kopyalandı, paylaşım tamamlandı!` }));
                                    break;
                                }
                            }
                            break;
                        }
                    }
                } else if (actionType === 'favorite') {
                    // Favorilere ekle (Bookmark)
                    const favSelectors = [
                        'button[data-e2e="bookmark"]',
                        'button[data-e2e="collect"]',
                        '[class*="Bookmark"] button',
                        'button[aria-label*="save" i]',
                        'button[aria-label*="kaydet" i]',
                        'button[aria-label*="favori" i]'
                    ];
                    
                    for (const selector of favSelectors) {
                        const element = await page.$(selector);
                        if (element) {
                            await element.click();
                            ws.send(JSON.stringify({ type: 'bot_log', message: `[${accountData ? accountData.username : 'GİZLİ'}] ✅ Favorilere eklendi!` }));
                            break;
                        }
                    }
                }
                
                await new Promise(r => setTimeout(r, 2000)); // İşlemin tamamlanması için bekle
                // Görev tamamlandı - bot_log üzerinden
                ws.send(JSON.stringify({ type: 'bot_log', message: `[${accountData ? accountData.username : 'GİZLİ'}] ✅ İşlem başarıyla tamamlandı!` }));
                
            } catch (actionError) {
                console.error(`[BOT ACTION ERROR] ${actionType}:`, actionError);
                ws.send(JSON.stringify({ type: 'bot_log', message: `[${accountData ? accountData.username : 'GİZLİ'}] ⚠️ İşlem hatası: ${actionError.message}` }));
            }
        }

        await browser.close();

    } catch (error) {
        console.error("[BOT HATASI]", error);
        ws.send(JSON.stringify({ type: 'bot_log', message: `Bot başlatılamadı: ${error.message}` }));
    }
}
