import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import pino from 'pino';
import mongoose from 'mongoose';
import makeWASocket, {
  Browsers,
  BufferJSON,
  DisconnectReason,
  fetchLatestBaileysVersion,
  initAuthCreds,
  makeCacheableSignalKeyStore,
  proto,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(
  (process.env.NGINX_PORT && process.env.PORT === process.env.NGINX_PORT
    ? process.env.DEFAULT_APP_PORT
    : process.env.PORT) || 3000
);
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(__dirname, 'data');
const LEGACY_SESSIONS_DIR = path.resolve(__dirname, 'sessions');
const SESSIONS_ROOT = process.env.SESSIONS_DIR
  ? path.resolve(process.env.SESSIONS_DIR)
  : !process.env.DATA_DIR && fs.existsSync(LEGACY_SESSIONS_DIR)
    ? LEGACY_SESSIONS_DIR
    : path.join(DATA_DIR, 'sessions');
const STATE_FILE = path.resolve(DATA_DIR, 'app-state.json');
if (!STATE_FILE.startsWith(DATA_DIR + path.sep)) {
  throw new Error('مسار ملف الحالة غير مصرح به');
}
const MONGODB_URI = (process.env.MONGODB_URI || '').trim();
const MAX_SESSIONS = 100;
const MAX_LOGS = 200;
const MAX_DEDUP_IDS = 1000;
const KEEP_ALIVE_INTERVAL_MS = 4 * 60 * 1000; // 4 minutes
const heartColors = ['❤️', '💙', '🖤', '💜', '💖', '💛', '🤍', '🧡'];

const logger = pino({ level: process.env.LOG_LEVEL || 'silent' });

const app = express();
app.use(
  cors({
    origin: '*',
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);
app.options('*', cors({ origin: '*' }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const httpServer = http.createServer(app);
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
  transports: ['websocket', 'polling'],
  allowEIO3: true,
  pingInterval: 25000,
  pingTimeout: 60000,
});

// ---------------------------------------------------------------------------
// Multi-Session Store & Global Logs
// ---------------------------------------------------------------------------

/** @type {Map<string, any>} */
const sessions = new Map();
/** @type {Map<string, { settings?: { autoView?: boolean, autoLike?: boolean }, stats?: { totalStatuses?: number, viewedCount?: number, likedCount?: number }, createdAt?: string }>} */
const persistedMetaByPhone = new Map();
const activityLogs = [];

let stateWriteTimer = null;
let stateWriteQueue = Promise.resolve();

function ensureDataDirectories() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(SESSIONS_ROOT)) {
    fs.mkdirSync(SESSIONS_ROOT, { recursive: true });
  }
}

function buildSerializableAppState() {
  const sessionsSnapshot = Object.create(null);

  for (const [phone, meta] of persistedMetaByPhone.entries()) {
    if (!isValidPhoneNumber(phone) || isUnsafeKeyName(phone)) continue;
    sessionsSnapshot[phone] = {
      settings: {
        autoView: typeof meta.settings?.autoView === 'boolean' ? meta.settings.autoView : true,
        autoLike: typeof meta.settings?.autoLike === 'boolean' ? meta.settings.autoLike : true,
      },
      stats: {
        totalStatuses: Number(meta.stats?.totalStatuses || 0),
        viewedCount: Number(meta.stats?.viewedCount || 0),
        likedCount: Number(meta.stats?.likedCount || 0),
      },
      createdAt: typeof meta.createdAt === 'string' ? meta.createdAt : new Date().toISOString(),
    };
  }

  for (const session of sessions.values()) {
    if (!isValidPhoneNumber(session.phoneNumber) || isUnsafeKeyName(session.phoneNumber)) continue;
    sessionsSnapshot[session.phoneNumber] = {
      settings: {
        autoView: Boolean(session.settings?.autoView),
        autoLike: Boolean(session.settings?.autoLike),
      },
      stats: {
        totalStatuses: Number(session.stats?.totalStatuses || 0),
        viewedCount: Number(session.stats?.viewedCount || 0),
        likedCount: Number(session.stats?.likedCount || 0),
      },
      createdAt: session.createdAt,
    };
  }

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    sessions: sessionsSnapshot,
    activityLogs: activityLogs.slice(0, MAX_LOGS),
  };
}

function writeAppStateToDiskNow() {
  const payload = JSON.stringify(buildSerializableAppState(), null, 2);
  stateWriteQueue = stateWriteQueue
    .catch(() => {})
    .then(async () => {
      ensureDataDirectories();
      const tmpFile = `${STATE_FILE}.tmp.${process.pid}.${Date.now()}`;
      await fs.promises.writeFile(tmpFile, payload, 'utf8');
      await fs.promises.rename(tmpFile, STATE_FILE);
    })
    .catch((err) => {
      console.error('Failed to persist app-state.json:', err?.message || err);
    });
  return stateWriteQueue;
}

function schedulePersistAppState() {
  if (stateWriteTimer) {
    clearTimeout(stateWriteTimer);
  }
  stateWriteTimer = setTimeout(() => {
    stateWriteTimer = null;
    writeAppStateToDiskNow();
  }, 250);
  if (typeof stateWriteTimer.unref === 'function') {
    stateWriteTimer.unref();
  }
}

function loadPersistedAppState() {
  ensureDataDirectories();
  if (!fs.existsSync(STATE_FILE)) return;

  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw.sessions === 'object' && raw.sessions !== null) {
      for (const [phone, meta] of Object.entries(raw.sessions)) {
        const cleanPhone = sanitizePhoneNumber(phone);
        if (!isValidPhoneNumber(cleanPhone) || isUnsafeKeyName(cleanPhone)) continue;
        if (!meta || typeof meta !== 'object') continue;
        persistedMetaByPhone.set(cleanPhone, {
          settings: {
            autoView: typeof meta.settings?.autoView === 'boolean' ? meta.settings.autoView : true,
            autoLike: typeof meta.settings?.autoLike === 'boolean' ? meta.settings.autoLike : true,
          },
          stats: {
            totalStatuses: Math.max(0, Number(meta.stats?.totalStatuses || 0)),
            viewedCount: Math.max(0, Number(meta.stats?.viewedCount || 0)),
            likedCount: Math.max(0, Number(meta.stats?.likedCount || 0)),
          },
          createdAt: typeof meta.createdAt === 'string' ? meta.createdAt : new Date().toISOString(),
        });
      }
    }

    if (Array.isArray(raw?.activityLogs)) {
      activityLogs.length = 0;
      for (const item of raw.activityLogs.slice(0, MAX_LOGS)) {
        if (!item || typeof item !== 'object') continue;
        activityLogs.push({
          id: typeof item.id === 'string' ? item.id : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          timestamp: typeof item.timestamp === 'string' ? item.timestamp : new Date().toISOString(),
          accountPhone: typeof item.accountPhone === 'string' ? item.accountPhone : 'النظام',
          contactName: typeof item.contactName === 'string' ? item.contactName : 'جهة اتصال',
          contactPhone: typeof item.contactPhone === 'string' ? item.contactPhone : '',
          mediaType: typeof item.mediaType === 'string' ? item.mediaType : 'حالة',
          viewed: Boolean(item.viewed),
          liked: Boolean(item.liked),
          likedEmoji: typeof item.likedEmoji === 'string' ? item.likedEmoji : null,
          level: typeof item.level === 'string' ? item.level : 'info',
          message: typeof item.message === 'string' ? item.message : '',
        });
      }
    }
  } catch (err) {
    console.error('Failed to load persisted app-state.json:', err?.message || err);
  }
}

// ---------------------------------------------------------------------------
// Helper Functions
// ---------------------------------------------------------------------------

function sanitizePhoneNumber(input) {
  if (typeof input !== 'string') return '';
  const westernized = input
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  let digits = westernized.replace(/[^\d]/g, '');
  digits = digits.replace(/^0+/, '');
  return digits;
}

function isValidPhoneNumber(digits) {
  return /^\d{7,15}$/.test(digits);
}

function getSafeSessionDir(phoneNumber) {
  if (!isValidPhoneNumber(phoneNumber)) {
    throw new Error('رقم الهاتف غير صالح');
  }
  const targetDir = path.resolve(SESSIONS_ROOT, `session_${phoneNumber}`);
  if (!targetDir.startsWith(SESSIONS_ROOT + path.sep)) {
    throw new Error('مسار الجلسة غير مصرح به');
  }
  return targetDir;
}

// ---------------------------------------------------------------------------
// Persistent MongoDB Session Storage (`whatsapp_sessions`) + Local Fallback
// ---------------------------------------------------------------------------

const whatsappSessionSchema = new mongoose.Schema(
  {
    phoneNumber: { type: String, required: true, unique: true, index: true },
    creds: { type: String, default: null },
    keys: { type: mongoose.Schema.Types.Mixed, default: {} },
    settings: {
      autoView: { type: Boolean, default: true },
      autoLike: { type: Boolean, default: true },
    },
    updatedAt: { type: Date, default: Date.now },
  },
  {
    collection: 'whatsapp_sessions',
    minimize: false,
    versionKey: false,
  }
);

const WhatsAppSessionModel =
  mongoose.models.WhatsAppSession ||
  mongoose.model('WhatsAppSession', whatsappSessionSchema);

let mongoConnected = false;

function isMongoActive() {
  return mongoConnected && mongoose.connection.readyState === 1;
}

function escapeMongoField(key) {
  return String(key)
    .replace(/%/g, '%25')
    .replace(/\./g, '%2E')
    .replace(/\$/g, '%24');
}

function unescapeMongoField(key) {
  return String(key)
    .replace(/%24/g, '$')
    .replace(/%2E/g, '.')
    .replace(/%25/g, '%');
}

function isUnsafeKeyName(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

async function initMongoStorage() {
  if (!MONGODB_URI) {
    console.log('MONGODB_URI is not set — using local ./sessions folder fallback.');
    return false;
  }

  mongoose.connection.on('disconnected', () => {
    mongoConnected = false;
    console.warn('MongoDB disconnected.');
  });

  mongoose.connection.on('reconnected', () => {
    mongoConnected = true;
    console.log('MongoDB reconnected.');
  });

  try {
    await mongoose.connect(MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      maxPoolSize: 20,
    });
    mongoConnected = true;
    console.log('Connected to MongoDB (collection: whatsapp_sessions).');
    return true;
  } catch (err) {
    mongoConnected = false;
    console.error(
      'MongoDB connection failed, falling back to local ./sessions folder:',
      err?.message || err
    );
    return false;
  }
}

async function useMongoAuthState(phoneNumber) {
  const cleanPhone = sanitizePhoneNumber(phoneNumber);
  if (!isValidPhoneNumber(cleanPhone)) {
    throw new Error('رقم الهاتف غير صالح');
  }

  const doc = await WhatsAppSessionModel.findOne({ phoneNumber: String(cleanPhone) }).lean();

  let creds = initAuthCreds();
  if (doc?.creds && typeof doc.creds === 'string') {
    try {
      const parsed = JSON.parse(doc.creds, BufferJSON.reviver);
      if (parsed && typeof parsed === 'object') {
        creds = parsed;
      }
    } catch (err) {
      console.error(`[${cleanPhone}] Failed to parse MongoDB creds, reinitializing:`, err?.message || err);
    }
  }

  /** @type {Map<string, Map<string, string>>} */
  const keysCache = new Map();
  if (doc?.keys && typeof doc.keys === 'object') {
    for (const [escapedCat, catObj] of Object.entries(doc.keys)) {
      if (!catObj || typeof catObj !== 'object') continue;
      const category = unescapeMongoField(escapedCat);
      if (isUnsafeKeyName(category)) continue;
      const catMap = new Map();
      for (const [escapedId, serialized] of Object.entries(catObj)) {
        const id = unescapeMongoField(escapedId);
        if (isUnsafeKeyName(id)) continue;
        if (typeof serialized === 'string') {
          catMap.set(id, serialized);
        }
      }
      keysCache.set(category, catMap);
    }
  }

  let writeQueue = Promise.resolve();
  const enqueueWrite = (taskFn) => {
    const run = writeQueue.catch(() => {}).then(taskFn);
    writeQueue = run.catch(() => {});
    return run;
  };

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          const catMap = keysCache.get(type);
          if (!catMap) return data;

          for (const id of ids) {
            const raw = catMap.get(id);
            if (typeof raw !== 'string') continue;
            try {
              let value = JSON.parse(raw, BufferJSON.reviver);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              if (value !== null && value !== undefined) {
                data[id] = value;
              }
            } catch {
              // Ignore malformed key record
            }
          }
          return data;
        },
        set: async (data) => {
          const setOps = {
            phoneNumber: String(cleanPhone),
            updatedAt: new Date(),
          };
          const unsetOps = {};
          let hasChanges = false;

          for (const category of Object.keys(data || {})) {
            if (isUnsafeKeyName(category)) continue;
            const safeCategory = escapeMongoField(category);
            if (!keysCache.has(category)) {
              keysCache.set(category, new Map());
            }
            const catMap = keysCache.get(category);
            const entries = data[category] || {};

            for (const id of Object.keys(entries)) {
              if (isUnsafeKeyName(id)) continue;
              const safeId = escapeMongoField(id);
              const mongoPath = `keys.${safeCategory}.${safeId}`;
              const value = entries[id];

              if (value !== null && value !== undefined) {
                const serialized = JSON.stringify(value, BufferJSON.replacer);
                catMap.set(id, serialized);
                setOps[mongoPath] = serialized;
                hasChanges = true;
              } else {
                catMap.delete(id);
                unsetOps[mongoPath] = '';
                hasChanges = true;
              }
            }
          }

          if (!hasChanges) return;

          const updatePayload = { $set: setOps };
          if (Object.keys(unsetOps).length > 0) {
            updatePayload.$unset = unsetOps;
          }

          await enqueueWrite(() =>
            WhatsAppSessionModel.updateOne(
              { phoneNumber: String(cleanPhone) },
              updatePayload,
              { upsert: true }
            )
          );
        },
        clear: async () => {
          keysCache.clear();
          await enqueueWrite(() =>
            WhatsAppSessionModel.updateOne(
              { phoneNumber: String(cleanPhone) },
              {
                $set: {
                  phoneNumber: String(cleanPhone),
                  keys: {},
                  updatedAt: new Date(),
                },
              },
              { upsert: true }
            )
          );
        },
        list: async function* (type) {
          const catMap = keysCache.get(type);
          if (!catMap) return;
          for (const [id, raw] of catMap.entries()) {
            try {
              let value = JSON.parse(raw, BufferJSON.reviver);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              if (value !== null && value !== undefined) {
                yield [id, value];
              }
            } catch {
              // Ignore malformed key record
            }
          }
        },
        listIds: async function* (type) {
          const catMap = keysCache.get(type);
          if (!catMap) return;
          for (const id of catMap.keys()) {
            yield id;
          }
        },
      },
    },
    saveCreds: async () => {
      const serializedCreds = JSON.stringify(creds, BufferJSON.replacer);
      await enqueueWrite(() =>
        WhatsAppSessionModel.updateOne(
          { phoneNumber: String(cleanPhone) },
          {
            $set: {
              phoneNumber: String(cleanPhone),
              creds: serializedCreds,
              updatedAt: new Date(),
            },
          },
          { upsert: true }
        )
      );
    },
  };
}

function loadSessionSettingsFromDisk(sessionDir) {
  const settingsFile = path.join(sessionDir, 'bot-settings.json');
  try {
    if (fs.existsSync(settingsFile)) {
      const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      return {
        autoView: typeof raw.autoView === 'boolean' ? raw.autoView : true,
        autoLike: typeof raw.autoLike === 'boolean' ? raw.autoLike : true,
      };
    }
  } catch (err) {
    console.error(`Failed to read settings in ${sessionDir}:`, err.message);
  }
  return {
    autoView: true,
    autoLike: true,
  };
}

function saveSessionSettingsToDisk(sessionDir, settings) {
  try {
    if (!fs.existsSync(sessionDir)) {
      fs.mkdirSync(sessionDir, { recursive: true });
    }
    fs.writeFileSync(
      path.join(sessionDir, 'bot-settings.json'),
      JSON.stringify(settings, null, 2),
      'utf8'
    );
  } catch (err) {
    console.error(`Failed to write settings in ${sessionDir}:`, err.message);
  }
}

async function persistSessionSettings(session) {
  const normalized = {
    autoView: Boolean(session.settings?.autoView),
    autoLike: Boolean(session.settings?.autoLike),
  };
  if (isMongoActive()) {
    try {
      await WhatsAppSessionModel.updateOne(
        { phoneNumber: String(session.phoneNumber) },
        {
          $set: {
            phoneNumber: String(session.phoneNumber),
            settings: normalized,
            updatedAt: new Date(),
          },
        },
        { upsert: true }
      );
      return;
    } catch (err) {
      console.error(`[${session.phoneNumber}] Failed to save settings in MongoDB:`, err?.message || err);
    }
  }
  saveSessionSettingsToDisk(session.sessionDir, normalized);
}

async function getAuthStateForSession(session) {
  if (isMongoActive()) {
    return useMongoAuthState(session.phoneNumber);
  }
  if (!fs.existsSync(session.sessionDir)) {
    fs.mkdirSync(session.sessionDir, { recursive: true });
  }
  return useMultiFileAuthState(session.sessionDir);
}

async function deletePersistedSessionData(phoneNumber, sessionDir, { preserveSettings = false, preservedSettings = null } = {}) {
  const cleanPhone = sanitizePhoneNumber(String(phoneNumber || ''));
  if (!isValidPhoneNumber(cleanPhone)) return;

  if (isMongoActive()) {
    try {
      if (preserveSettings && preservedSettings) {
        await WhatsAppSessionModel.updateOne(
          { phoneNumber: String(cleanPhone) },
          {
            $set: {
              phoneNumber: String(cleanPhone),
              creds: null,
              keys: {},
              settings: {
                autoView: Boolean(preservedSettings.autoView),
                autoLike: Boolean(preservedSettings.autoLike),
              },
              updatedAt: new Date(),
            },
          },
          { upsert: true }
        );
      } else {
        await WhatsAppSessionModel.deleteOne({ phoneNumber: String(cleanPhone) });
      }
    } catch (err) {
      console.error(`[${cleanPhone}] MongoDB session cleanup error:`, err?.message || err);
    }
  }

  if (sessionDir && fs.existsSync(sessionDir)) {
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
  if (!preserveSettings) {
    persistedMetaByPhone.delete(cleanPhone);
    schedulePersistAppState();
  }
  if (preserveSettings && preservedSettings && !isMongoActive() && sessionDir) {
    saveSessionSettingsToDisk(sessionDir, preservedSettings);
  }
}

function formatJidPhone(jid) {
  if (!jid || typeof jid !== 'string') return 'غير معروف';
  const raw = jid.split('@')[0].split(':')[0];
  return raw ? `+${raw}` : 'غير معروف';
}

function formatPairingCode(code) {
  if (!code || typeof code !== 'string') return '';
  const clean = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

function detectStatusType(message) {
  if (!message || typeof message !== 'object') return 'حالة';
  if (message.imageMessage) return 'صورة';
  if (message.videoMessage) return 'فيديو';
  if (message.audioMessage) return 'رسالة صوتية';
  if (message.extendedTextMessage || message.conversation) return 'نص';
  if (message.stickerMessage) return 'ملصق';
  return 'حالة';
}

function isProtocolOnlyMessage(message) {
  if (!message || typeof message !== 'object') return true;
  const contentKeys = Object.keys(message).filter(
    (k) =>
      k !== 'senderKeyDistributionMessage' &&
      k !== 'protocolMessage' &&
      k !== 'messageContextInfo'
  );
  return contentKeys.length === 0;
}

function serializeSession(session) {
  return {
    phoneNumber: session.phoneNumber,
    displayPhone: `+${session.phoneNumber}`,
    connectionStatus: session.connectionStatus,
    statusMessage: session.statusMessage,
    pairingCode: session.pairingCode,
    connectedUser: session.connectedUser,
    settings: { ...session.settings },
    stats: { ...session.stats },
    createdAt: session.createdAt,
  };
}

function getGlobalStats() {
  let connectedAccounts = 0;
  let totalStatuses = 0;
  let viewedCount = 0;
  let likedCount = 0;

  for (const session of sessions.values()) {
    if (session.connectionStatus === 'connected') {
      connectedAccounts += 1;
    }
    totalStatuses += session.stats.totalStatuses;
    viewedCount += session.stats.viewedCount;
    likedCount += session.stats.likedCount;
  }

  return {
    activeAccounts: sessions.size,
    connectedAccounts,
    maxSessions: MAX_SESSIONS,
    totalStatuses,
    viewedCount,
    likedCount,
  };
}

function emitGlobalStats() {
  io.emit('stats-update', getGlobalStats());
}

function emitSessionUpdate(session) {
  if (!session || session.isManualDisconnect || session.manualLogout || !sessions.has(session.phoneNumber)) {
    return;
  }
  io.emit('session-updated', serializeSession(session));
  emitGlobalStats();
}

function emitFullState(targetSocket = io) {
  targetSocket.emit('bot-state', {
    maxSessions: MAX_SESSIONS,
    sessions: Array.from(sessions.values()).map(serializeSession),
    globalStats: getGlobalStats(),
    logs: activityLogs,
  });
}

function addActivityLog(entry) {
  const item = {
    id: entry.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
    accountPhone: entry.accountPhone || 'النظام',
    contactName: entry.contactName || 'جهة اتصال',
    contactPhone: entry.contactPhone || '',
    mediaType: entry.mediaType || 'حالة',
    viewed: Boolean(entry.viewed),
    liked: Boolean(entry.liked),
    likedEmoji: entry.likedEmoji || null,
    level: entry.level || 'info', // 'info' | 'success' | 'warning' | 'error'
    message: entry.message || '',
  };

  activityLogs.unshift(item);
  if (activityLogs.length > MAX_LOGS) {
    activityLogs.length = MAX_LOGS;
  }

  schedulePersistAppState();
  io.emit('activity-log', item);
  return item;
}

function clearSessionReconnectTimer(session) {
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
}

async function hasSessionCreds(session) {
  if (!session) return false;
  if (isMongoActive()) {
    try {
      const doc = await WhatsAppSessionModel.findOne(
        { phoneNumber: String(session.phoneNumber), creds: { $type: 'string', $ne: '' } },
        { _id: 1 }
      ).lean();
      if (doc) return true;
    } catch {
      // Fall through to local check
    }
  }
  try {
    return fs.existsSync(path.join(session.sessionDir, 'creds.json'));
  } catch {
    return false;
  }
}

async function closeSessionSocket(session) {
  if (!session?.sock) return;
  try {
    session.sock.ev.removeAllListeners();
    await session.sock.end(undefined);
  } catch {
    // Ignore cleanup errors on already closed socket
  }
  session.sock = null;
}

function getOrCreateSession(phoneNumber, initialSettings = null) {
  if (sessions.has(phoneNumber)) {
    const existing = sessions.get(phoneNumber);
    if (initialSettings) {
      existing.settings = {
        autoView: typeof initialSettings.autoView === 'boolean' ? initialSettings.autoView : existing.settings.autoView,
        autoLike: typeof initialSettings.autoLike === 'boolean' ? initialSettings.autoLike : existing.settings.autoLike,
      };
    }
    return existing;
  }

  if (sessions.size >= MAX_SESSIONS) {
    return null;
  }

  const sessionDir = getSafeSessionDir(phoneNumber);
  const savedMeta = persistedMetaByPhone.get(phoneNumber);
  const diskSettings = loadSessionSettingsFromDisk(sessionDir);
  const baseSettings = savedMeta?.settings
    ? {
        autoView: typeof savedMeta.settings.autoView === 'boolean' ? savedMeta.settings.autoView : diskSettings.autoView,
        autoLike: typeof savedMeta.settings.autoLike === 'boolean' ? savedMeta.settings.autoLike : diskSettings.autoLike,
      }
    : diskSettings;
  const resolvedSettings = initialSettings
    ? {
        autoView: typeof initialSettings.autoView === 'boolean' ? initialSettings.autoView : baseSettings.autoView,
        autoLike: typeof initialSettings.autoLike === 'boolean' ? initialSettings.autoLike : baseSettings.autoLike,
      }
    : baseSettings;

  const session = {
    phoneNumber,
    sessionDir,
    sock: null,
    connectionStatus: 'disconnected',
    statusMessage: 'جاري تهيئة الجلسة...',
    pairingCode: null,
    connectedUser: null,
    settings: resolvedSettings,
    stats: {
      totalStatuses: Number(savedMeta?.stats?.totalStatuses || 0),
      viewedCount: Number(savedMeta?.stats?.viewedCount || 0),
      likedCount: Number(savedMeta?.stats?.likedCount || 0),
    },
    processedStatuses: new Set(),
    lastHeartEmoji: null,
    isConnecting: false,
    isManualDisconnect: false,
    manualLogout: false,
    reconnectTimer: null,
    pendingPairing: false,
    createdAt: savedMeta?.createdAt || new Date().toISOString(),
  };

  sessions.set(phoneNumber, session);
  persistedMetaByPhone.set(phoneNumber, {
    settings: { ...session.settings },
    stats: { ...session.stats },
    createdAt: session.createdAt,
  });
  schedulePersistAppState();
  return session;
}

// ---------------------------------------------------------------------------
// Per-Session Baileys Connection & Pairing Logic
// ---------------------------------------------------------------------------

async function startSessionConnection(session, options = {}) {
  const { requestPairing = false, forceFresh = false } = options;

  if (session.isConnecting && !forceFresh) {
    return;
  }

  clearSessionReconnectTimer(session);
  session.isConnecting = true;
  session.isManualDisconnect = false;
  session.manualLogout = false;
  if (requestPairing) {
    session.pendingPairing = true;
  }

  const isSessionCancelled = () =>
    session.isManualDisconnect || session.manualLogout || !sessions.has(session.phoneNumber);

  try {
    if (forceFresh) {
      await closeSessionSocket(session);
    }

    if (isSessionCancelled()) {
      return;
    }

    if (!isMongoActive() && !fs.existsSync(session.sessionDir)) {
      fs.mkdirSync(session.sessionDir, { recursive: true });
    }

    session.connectionStatus = 'connecting';
    session.statusMessage = session.pendingPairing
      ? 'جاري تهيئة الاتصال لطلب رمز الربط...'
      : 'جاري الاتصال بخوادم واتساب...';
    emitSessionUpdate(session);

    const { state, saveCreds } = await getAuthStateForSession(session);
    if (isSessionCancelled()) {
      return;
    }

    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch {
      version = undefined;
    }

    if (isSessionCancelled()) {
      return;
    }

    const socketConfig = {
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, logger),
      },
      logger,
      browser: Browsers.ubuntu('Chrome'),
      keepAliveIntervalMs: 20000,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
    };

    if (version) {
      socketConfig.version = version;
    }

    const sock = makeWASocket(socketConfig);
    session.sock = sock;

    let saveCredsQueue = Promise.resolve();
    sock.ev.on('creds.update', () => {
      if (isSessionCancelled() || session.sock !== sock) return;
      saveCredsQueue = saveCredsQueue
        .then(() => saveCreds())
        .catch((err) => {
          console.error(`[${session.phoneNumber}] Failed to save credentials:`, err?.message || err);
        });
    });

    let pairingRequestedForThisSocket = false;

    const triggerPairingIfNeeded = async () => {
      if (
        !session.pendingPairing ||
        pairingRequestedForThisSocket ||
        session.sock !== sock ||
        sock.authState.creds.registered
      ) {
        return;
      }

      pairingRequestedForThisSocket = true;
      const targetPhone = sanitizePhoneNumber(session.phoneNumber);
      if (!isValidPhoneNumber(targetPhone)) {
        pairingRequestedForThisSocket = false;
        return;
      }

      // Brief delay ensures Noise handshake & WA socket registration are ready
      setTimeout(async () => {
        try {
          if (
            session.sock !== sock ||
            sock.authState.creds.registered ||
            isSessionCancelled()
          ) {
            return;
          }
          const rawCode = await sock.requestPairingCode(targetPhone);
          if (session.sock !== sock || isSessionCancelled()) {
            return;
          }
          const formatted = formatPairingCode(rawCode);

          session.connectionStatus = 'waiting_pairing';
          session.statusMessage = `أدخل الرمز ${formatted} في واتساب على الهاتف`;
          session.pairingCode = formatted;
          emitSessionUpdate(session);

          io.emit('pairing-code', {
            phoneNumber: targetPhone,
            displayPhone: `+${targetPhone}`,
            code: formatted,
            rawCode,
          });

          addActivityLog({
            accountPhone: `+${targetPhone}`,
            contactName: `+${targetPhone}`,
            contactPhone: `+${targetPhone}`,
            mediaType: 'النظام',
            level: 'info',
            message: `تم إصدار رمز الربط: ${formatted}`,
          });
        } catch (err) {
          if (isSessionCancelled()) return;
          pairingRequestedForThisSocket = false;
          const msg = err?.message || 'فشل إصدار رمز الربط';
          console.error(`[${targetPhone}] requestPairingCode error:`, err);

          io.emit('pairing-error', {
            phoneNumber: targetPhone,
            message: `تعذّر إصدار رمز الربط للرقم +${targetPhone}: ${msg}`,
          });

          session.connectionStatus = 'disconnected';
          session.statusMessage = 'تعذّر إصدار رمز الربط. حاول مجدداً.';
          session.pairingCode = null;
          emitSessionUpdate(session);

          addActivityLog({
            accountPhone: `+${targetPhone}`,
            contactName: `+${targetPhone}`,
            contactPhone: `+${targetPhone}`,
            mediaType: 'النظام',
            level: 'error',
            message: `فشل إصدار رمز الربط: ${msg}`,
          });
        }
      }, 1500);
    };

    sock.ev.on('connection.update', async (update) => {
      // Ignore events from stale replaced or manually deleted sockets
      if (session.sock !== sock || isSessionCancelled()) return;

      const { connection, lastDisconnect, qr } = update;

      if (qr && session.pendingPairing && !sock.authState.creds.registered) {
        await triggerPairingIfNeeded();
      }

      if (connection === 'connecting') {
        if (!session.pairingCode) {
          session.connectionStatus = 'connecting';
          session.statusMessage = 'جاري الاتصال بواتساب...';
          emitSessionUpdate(session);
        }
      }

      if (connection === 'open') {
        session.pendingPairing = false;
        const userId = sock.user?.id || '';
        const userPhone = formatJidPhone(userId);
        const userName = sock.user?.name || `+${session.phoneNumber}`;

        session.connectionStatus = 'connected';
        session.statusMessage = 'متصل ويعمل الآن على مراقبة الحالات';
        session.pairingCode = null;
        session.connectedUser = {
          id: userId,
          name: userName,
          phone: userPhone,
        };
        emitSessionUpdate(session);

        addActivityLog({
          accountPhone: `+${session.phoneNumber}`,
          contactName: userName,
          contactPhone: userPhone,
          mediaType: 'النظام',
          level: 'success',
          message: 'تم الاتصال بحساب واتساب بنجاح',
        });
      }

      if (connection === 'close') {
        if (isSessionCancelled()) {
          return;
        }

        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect =
          !session.isManualDisconnect &&
          !session.manualLogout &&
          statusCode !== DisconnectReason.loggedOut;

        if (statusCode === DisconnectReason.loggedOut) {
          session.pendingPairing = false;
          sessions.delete(session.phoneNumber);
          await closeSessionSocket(session);
          await deletePersistedSessionData(session.phoneNumber, session.sessionDir);
          io.emit('session-removed', { phoneNumber: session.phoneNumber });
          io.emit('sessions_update', {
            maxSessions: MAX_SESSIONS,
            sessions: Array.from(sessions.values()).map(serializeSession),
            globalStats: getGlobalStats(),
          });
          emitGlobalStats();

          addActivityLog({
            accountPhone: `+${session.phoneNumber}`,
            contactName: `+${session.phoneNumber}`,
            mediaType: 'النظام',
            level: 'warning',
            message: 'انتهت الجلسة أو تم تسجيل الخروج من الهاتف وتم حذف الجلسة',
          });
          return;
        }

        const hasSavedAuth = (await hasSessionCreds(session)) || session.pendingPairing;
        if (shouldReconnect && hasSavedAuth) {
          const isRestartRequired = statusCode === DisconnectReason.restartRequired;
          const delayMs = 2000;

          session.isConnecting = false;
          session.connectionStatus = 'connecting';
          session.statusMessage = isRestartRequired
            ? 'إعادة تشغيل الاتصال بعد الربط خلال ثانيتين...'
            : 'انقطع الاتصال، جاري إعادة الاتصال تلقائياً خلال ثانيتين...';
          session.connectedUser = null;
          emitSessionUpdate(session);

          clearSessionReconnectTimer(session);
          session.reconnectTimer = setTimeout(() => {
            if (!isSessionCancelled()) {
              startSessionConnection(session).catch((err) => {
                console.error(`[${session.phoneNumber}] Reconnect error:`, err);
              });
            }
          }, delayMs);
        } else if (!isSessionCancelled()) {
          session.connectionStatus = 'disconnected';
          session.statusMessage = 'غير متصل';
          session.pairingCode = null;
          session.connectedUser = null;
          emitSessionUpdate(session);
        }
      }
    });

    // Listen to incoming WhatsApp Status updates independently for this session
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (session.sock !== sock) return;
      if (type !== 'notify' && type !== 'append') return;

      for (const msg of messages) {
        try {
          if (!msg?.key || msg.key.remoteJid !== 'status@broadcast') continue;
          if (msg.key.fromMe) continue;
          if (!msg.message || isProtocolOnlyMessage(msg.message)) continue;

          const participantJid = msg.key.participant || msg.key.participantAlt;
          if (!participantJid) continue;

          const dedupKey = msg.key.id || `${participantJid}:${msg.messageTimestamp || ''}`;
          if (session.processedStatuses.has(dedupKey)) continue;
          session.processedStatuses.add(dedupKey);
          if (session.processedStatuses.size > MAX_DEDUP_IDS) {
            const oldest = session.processedStatuses.values().next().value;
            session.processedStatuses.delete(oldest);
          }

          const statusJidList = Array.from(
            new Set([msg.key.participant, msg.key.participantAlt].filter(Boolean))
          );

          const contactPhone = formatJidPhone(
            msg.key.participantAlt?.includes('@s.whatsapp.net')
              ? msg.key.participantAlt
              : participantJid
          );
          const contactName = msg.pushName || contactPhone;
          const mediaType = detectStatusType(msg.message);

          session.stats.totalStatuses += 1;

          let viewed = false;
          let liked = false;
          let likedEmoji = null;
          const errors = [];

          // 1. Auto-View Status
          if (session.settings.autoView && session.sock === sock) {
            try {
              await sock.readMessages([msg.key]);
              viewed = true;
              session.stats.viewedCount += 1;
            } catch (err) {
              errors.push(`خطأ المشاهدة: ${err?.message || 'غير معروف'}`);
            }
          }

          // Small natural pause before sending heart reaction
          if (session.settings.autoView && session.settings.autoLike) {
            await new Promise((resolve) => setTimeout(resolve, 450));
          }

          // 2. Auto-Like Status with Curated Multi-Color Heart (strictly no green heart, never repeating consecutively)
          if (session.settings.autoLike && session.sock === sock) {
            const availableHearts = heartColors.filter((emoji) => emoji !== session.lastHeartEmoji);
            const chosenHeart =
              availableHearts[Math.floor(Math.random() * availableHearts.length)] || heartColors[0];
            session.lastHeartEmoji = chosenHeart;
            try {
              await sock.sendMessage(
                'status@broadcast',
                {
                  react: {
                    text: chosenHeart,
                    key: msg.key,
                  },
                },
                {
                  statusJidList,
                }
              );
              liked = true;
              likedEmoji = chosenHeart;
              session.stats.likedCount += 1;
            } catch (err) {
              errors.push(`خطأ الإعجاب (${chosenHeart}): ${err?.message || 'غير معروف'}`);
            }
          }

          emitSessionUpdate(session);
          schedulePersistAppState();

          const actions = [];
          if (viewed) actions.push('تمت المشاهدة');
          if (liked) actions.push(`تم التفاعل بقلب ${likedEmoji}`);

          let actionMessage = 'تم رصد حالة جديدة (التشغيل التلقائي متوقف)';
          let level = 'info';

          if (errors.length > 0 && actions.length === 0) {
            actionMessage = errors.join(' | ');
            level = 'error';
          } else if (errors.length > 0 && actions.length > 0) {
            actionMessage = `${actions.join(' · ')} | ${errors.join(' | ')}`;
            level = 'warning';
          } else if (actions.length > 0) {
            actionMessage = actions.join(' · ');
            level = 'success';
          }

          addActivityLog({
            accountPhone: `+${session.phoneNumber}`,
            contactName,
            contactPhone,
            mediaType,
            viewed,
            liked,
            likedEmoji,
            level,
            message: actionMessage,
          });
        } catch (err) {
          console.error(`[${session.phoneNumber}] Status processing error:`, err);
        }
      }
    });
  } catch (err) {
    console.error(`[${session.phoneNumber}] startSessionConnection error:`, err);
    session.isConnecting = false;
    session.connectionStatus = 'disconnected';
    session.statusMessage = `حدث خطأ أثناء الاتصال: ${err?.message || 'خطأ غير متوقع'}`;
    session.pairingCode = null;
    emitSessionUpdate(session);

    const hasSavedAuth = !isSessionCancelled() && ((await hasSessionCreds(session)) || session.pendingPairing);
    if (hasSavedAuth) {
      clearSessionReconnectTimer(session);
      session.reconnectTimer = setTimeout(() => {
        if (!isSessionCancelled()) {
          startSessionConnection(session).catch((retryErr) => {
            console.error(`[${session.phoneNumber}] Auto-healing retry error:`, retryErr);
          });
        }
      }, 2000);
    }
  } finally {
    session.isConnecting = false;
  }
}

async function disconnectAndDeleteSession(phoneNumber) {
  const cleanPhone = sanitizePhoneNumber(String(phoneNumber || ''));
  if (!isValidPhoneNumber(cleanPhone)) {
    return false;
  }

  const sessionFolderPath = getSafeSessionDir(cleanPhone);
  const session = sessions.get(cleanPhone);

  if (session) {
    // 1. Mark as manually disconnected & cancel timers BEFORE closing socket so connection.update never reconnects
    session.isManualDisconnect = true;
    session.manualLogout = true;
    session.pendingPairing = false;
    clearSessionReconnectTimer(session);

    // 2. Remove from active sessions Map immediately
    const activeSock = session.sock;
    const wasConnected = session.connectionStatus === 'connected';
    session.sock = null;
    sessions.delete(cleanPhone);

    // 3. Safely attempt logout (with timeout if connected) and forcefully terminate the WebSocket
    if (activeSock) {
      try {
        activeSock.ev.removeAllListeners();
      } catch {
        // Ignore listener removal errors
      }
      if (wasConnected) {
        try {
          await Promise.race([
            activeSock.logout().catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 2000)),
          ]);
        } catch {
          // Socket may already be closed or disconnected
        }
      }
      try {
        activeSock.end(undefined);
      } catch {
        // Ignore end errors on already closed socket
      }
    }
  }

  // 4. Delete session from MongoDB (`whatsapp_sessions`) and local folder fallback
  await deletePersistedSessionData(cleanPhone, sessionFolderPath);

  // 5. Emit updated sessions list & removal event to all connected frontend clients immediately
  io.emit('session-removed', { phoneNumber: cleanPhone });
  io.emit('sessions_update', {
    maxSessions: MAX_SESSIONS,
    sessions: Array.from(sessions.values()).map(serializeSession),
    globalStats: getGlobalStats(),
  });
  emitGlobalStats();

  if (session) {
    addActivityLog({
      accountPhone: `+${cleanPhone}`,
      contactName: `+${cleanPhone}`,
      mediaType: 'النظام',
      level: 'warning',
      message: 'تم فصل الحساب وحذف بيانات الجلسة بنجاح',
    });
  }

  return Boolean(session);
}

async function restoreSavedSessionsOnBoot() {
  const candidates = [];

  if (isMongoActive()) {
    try {
      const savedDocs = await WhatsAppSessionModel.find(
        { creds: { $type: 'string', $ne: '' } },
        { phoneNumber: 1, settings: 1 }
      )
        .sort({ updatedAt: 1 })
        .limit(MAX_SESSIONS)
        .lean();

      for (const doc of savedDocs) {
        const cleanPhone = sanitizePhoneNumber(String(doc.phoneNumber || ''));
        if (!isValidPhoneNumber(cleanPhone)) continue;
        candidates.push({
          phoneNumber: cleanPhone,
          settings: doc.settings || null,
        });
      }
    } catch (err) {
      console.error('Failed to query saved sessions from MongoDB:', err?.message || err);
    }
  } else {
    if (!fs.existsSync(SESSIONS_ROOT)) {
      fs.mkdirSync(SESSIONS_ROOT, { recursive: true });
      return;
    }

    const entries = fs.readdirSync(SESSIONS_ROOT, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (candidates.length >= MAX_SESSIONS) break;

      const match = /^session_(\d{7,15})$/.exec(entry.name);
      if (!match) continue;

      const phoneNumber = match[1];
      const sessionDir = getSafeSessionDir(phoneNumber);
      if (!fs.existsSync(path.join(sessionDir, 'creds.json'))) {
        fs.rmSync(sessionDir, { recursive: true, force: true });
        continue;
      }

      candidates.push({ phoneNumber, settings: null });
    }
  }

  if (candidates.length === 0) {
    return;
  }

  let restoredCount = 0;
  const totalToRestore = Math.min(candidates.length, MAX_SESSIONS);

  for (const item of candidates) {
    if (restoredCount >= MAX_SESSIONS) break;
    const session = getOrCreateSession(item.phoneNumber, item.settings);
    if (!session) break;

    restoredCount += 1;
    // Spread reconnects so all up to 100 accounts start reconnecting within 3 seconds
    const staggerMs =
      totalToRestore <= 1
        ? 0
        : Math.min(Math.floor(((restoredCount - 1) / (totalToRestore - 1)) * 2500), 2500);

    setTimeout(() => {
      if (sessions.has(item.phoneNumber)) {
        startSessionConnection(session).catch((err) => {
          console.error(`[${item.phoneNumber}] Boot auto-reconnect failed:`, err);
        });
      }
    }, staggerMs);
  }

  if (restoredCount > 0) {
    emitFullState();
    console.log(
      `Restoring ${restoredCount} saved WhatsApp session(s) from ${
        isMongoActive() ? 'MongoDB (whatsapp_sessions)' : 'local ./sessions'
      } within 3 seconds...`
    );
  }
}

// ---------------------------------------------------------------------------
// Socket.IO Real-Time Handlers
// ---------------------------------------------------------------------------

io.on('connection', (clientSocket) => {
  emitFullState(clientSocket);

  clientSocket.on('request-pairing', async (payload) => {
    const rawPhone = payload?.phoneNumber || '';
    const cleanPhone = sanitizePhoneNumber(rawPhone);

    if (!isValidPhoneNumber(cleanPhone)) {
      clientSocket.emit('pairing-error', {
        message: 'يرجى إدخال رقم هاتف صحيح مع رمز الدولة (7 إلى 15 رقماً، مثال: 9665XXXXXXXX).',
      });
      return;
    }

    const existing = sessions.get(cleanPhone);
    if (existing && existing.connectionStatus === 'connected') {
      clientSocket.emit('pairing-error', {
        phoneNumber: cleanPhone,
        message: `الرقم +${cleanPhone} متصل ومربوط بالفعل.`,
      });
      return;
    }

    if (!existing && sessions.size >= MAX_SESSIONS) {
      clientSocket.emit('pairing-error', {
        message: `تم الوصول للحد الأقصى المسموح به (${MAX_SESSIONS} حساب نشط). يرجى فصل أحد الحسابات لإضافة رقم جديد.`,
      });
      return;
    }

    try {
      const session = getOrCreateSession(cleanPhone);
      if (!session) {
        clientSocket.emit('pairing-error', {
          message: `تم الوصول للحد الأقصى المسموح به (${MAX_SESSIONS} حساب نشط).`,
        });
        return;
      }

      // Preserve saved toggle settings if re-pairing the same number; wipe only Baileys auth state
      await closeSessionSocket(session);
      clearSessionReconnectTimer(session);
      const preservedSettings = { ...session.settings };
      await deletePersistedSessionData(cleanPhone, session.sessionDir, {
        preserveSettings: true,
        preservedSettings,
      });
      session.settings = preservedSettings;
      session.pairingCode = null;
      session.connectedUser = null;

      await startSessionConnection(session, { requestPairing: true, forceFresh: true });
    } catch (err) {
      clientSocket.emit('pairing-error', {
        phoneNumber: cleanPhone,
        message: `تعذّر بدء عملية الربط: ${err?.message || 'خطأ غير معروف'}`,
      });
    }
  });

  clientSocket.on('toggle-setting', async (payload) => {
    const phoneNumber = sanitizePhoneNumber(String(payload?.phoneNumber || ''));
    const key = payload?.key;
    const value = payload?.value;

    if (
      !phoneNumber ||
      (key !== 'autoView' && key !== 'autoLike') ||
      typeof value !== 'boolean'
    ) {
      return;
    }

    const session = sessions.get(phoneNumber);
    if (!session) return;

    session.settings[key] = value;
    await persistSessionSettings(session);
    schedulePersistAppState();
    emitSessionUpdate(session);

    const labelMap = {
      autoView: 'المشاهدة التلقائية',
      autoLike: 'تفاعل بقلوب ملونة متنوعة 💖',
    };
    addActivityLog({
      accountPhone: `+${phoneNumber}`,
      contactName: 'الإعدادات',
      mediaType: 'تحكم',
      level: 'info',
      message: `${value ? 'تم تفعيل' : 'تم إيقاف'} ${labelMap[key]}`,
    });
  });

  clientSocket.on('disconnect-session', async (payload, ack) => {
    const rawPhone = typeof payload === 'string' ? payload : payload?.phoneNumber || '';
    const phoneNumber = sanitizePhoneNumber(String(rawPhone));
    if (!phoneNumber) {
      if (typeof ack === 'function') ack({ ok: false, error: 'رقم الهاتف غير صالح' });
      return;
    }
    const removed = await disconnectAndDeleteSession(phoneNumber);
    if (typeof ack === 'function') {
      ack({ ok: removed, phoneNumber });
    }
  });

  clientSocket.on('clear-logs', async () => {
    activityLogs.length = 0;
    await writeAppStateToDiskNow();
    io.emit('logs-cleared');
  });
});

// ---------------------------------------------------------------------------
// REST API Endpoints
// ---------------------------------------------------------------------------

app.get('/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    status: 'alive',
    time: new Date(),
    uptimeSeconds: Math.floor(process.uptime()),
    activeSessions: sessions.size,
    storage: isMongoActive() ? 'mongodb' : 'local',
  });
});

app.get('/api/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    time: new Date(),
    uptimeSeconds: Math.floor(process.uptime()),
    activeAccounts: sessions.size,
    maxSessions: MAX_SESSIONS,
    storage: isMongoActive() ? 'mongodb' : 'local',
  });
});

app.get('/api/state', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    maxSessions: MAX_SESSIONS,
    sessions: Array.from(sessions.values()).map(serializeSession),
    globalStats: getGlobalStats(),
  });
});

app.post('/api/sessions/:phone/logout', async (req, res) => {
  const phoneNumber = sanitizePhoneNumber(req.params.phone || '');
  if (!isValidPhoneNumber(phoneNumber)) {
    return res.status(400).json({ error: 'رقم الهاتف غير صالح' });
  }
  const removed = await disconnectAndDeleteSession(phoneNumber);
  return res.json({ ok: removed });
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---------------------------------------------------------------------------
// 24/7 Immortal Keep-Alive Self-Ping & Process Safety
// ---------------------------------------------------------------------------

function resolveKeepAliveUrl() {
  const renderUrl = (process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (renderUrl) {
    return `${renderUrl}/health`;
  }
  const rawExternal =
    process.env.PUBLIC_URL ||
    (process.env.KOYEB_PUBLIC_DOMAIN ? `https://${process.env.KOYEB_PUBLIC_DOMAIN}` : '');
  const baseUrl = (rawExternal || `http://127.0.0.1:${PORT}`).trim().replace(/\/+$/, '');
  return `${baseUrl}/health`;
}

function startKeepAliveSelfPing() {
  const pingUrl = resolveKeepAliveUrl();
  const performPing = async () => {
    try {
      const response = await fetch(pingUrl, {
        method: 'GET',
        headers: { 'User-Agent': 'WhatsAppBot-KeepAlive/1.0' },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) {
        console.warn(`Keep-alive ping returned HTTP ${response.status} (${pingUrl})`);
      }
    } catch {
      // Fall back quietly to local loopback if external URL is temporarily unreachable
      if (!pingUrl.startsWith('http://127.0.0.1')) {
        fetch(`http://127.0.0.1:${PORT}/health`, {
          signal: AbortSignal.timeout(5000),
        }).catch(() => {});
      }
    }
  };

  setTimeout(performPing, 15000).unref();
  setInterval(performPing, KEEP_ALIVE_INTERVAL_MS).unref();
}

process.on('unhandledRejection', (err) => {
  console.error('Unhandled Promise Rejection:', err);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await writeAppStateToDiskNow();
    process.exit(0);
  });
}

httpServer.listen(PORT, '0.0.0.0', async () => {
  console.log(`Multi-Session WhatsApp Status Bot Server running at http://0.0.0.0:${PORT}`);
  loadPersistedAppState();
  startKeepAliveSelfPing();
  await initMongoStorage();
  await restoreSavedSessionsOnBoot();
});
