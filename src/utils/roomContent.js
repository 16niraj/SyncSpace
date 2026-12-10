import CryptoJS from "crypto-js";

export const DEFAULT_MODE = "text";
export const DEFAULT_LANGUAGE = "javascript";
export const MAX_CONTENT_LENGTH = 500000;
export const MAX_SERIALIZED_LENGTH = 1100000;
export const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

export const EXPIRY_HOURS = {
  "1h": 1,
  "3h": 3,
  "6h": 6,
};

export const CODE_LANGUAGES = [
  { id: "javascript", label: "JavaScript", ext: "js" },
  { id: "typescript", label: "TypeScript", ext: "ts" },
  { id: "python", label: "Python", ext: "py" },
  { id: "java", label: "Java", ext: "java" },
  { id: "cpp", label: "C++", ext: "cpp" },
  { id: "c", label: "C", ext: "c" },
  { id: "html", label: "HTML", ext: "html" },
  { id: "css", label: "CSS", ext: "css" },
  { id: "json", label: "JSON", ext: "json" },
  { id: "sql", label: "SQL", ext: "sql" },
  { id: "go", label: "Go", ext: "go" },
  { id: "rust", label: "Rust", ext: "rs" },
  { id: "markdown", label: "Markdown", ext: "md" },
  { id: "plaintext", label: "Plain Text", ext: "txt" },
];

const ROOM_ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;
const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  ".exe",
  ".bat",
  ".cmd",
  ".msi",
  ".sh",
  ".ps1",
  ".vbs",
  ".scr",
]);

/**
 * Generate a random alphanumeric room code.
 */
export function generateRoomId(length = 6) {
  let id = "";
  for (let i = 0; i < length; i++) {
    id += ROOM_ID_CHARS.charAt(Math.floor(Math.random() * ROOM_ID_CHARS.length));
  }
  return id;
}

/**
 * Validate that a room ID uses safe URL/database characters and length.
 */
export function isValidRoomId(roomId) {
  return typeof roomId === "string" && ROOM_ID_PATTERN.test(roomId);
}

/**
 * Validate uploaded file size and block risky executable extensions client-side.
 */
export function validateUploadFile(file) {
  if (!file) {
    return { valid: false, error: "No file selected." };
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error: "File is too large. Maximum allowed size is 5MB.",
    };
  }
  const dotIndex = file.name.lastIndexOf(".");
  const ext = dotIndex >= 0 ? file.name.slice(dotIndex).toLowerCase() : "";
  if (BLOCKED_UPLOAD_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: `Executable files (${ext}) are not permitted for security reasons.`,
    };
  }
  return { valid: true };
}

/**
 * Compute an ISO expiration timestamp for the selected expiry duration.
 */
export function computeExpiresAt(expiryKey) {
  const hours = EXPIRY_HOURS[expiryKey] ?? 1;
  const expiresAt = new Date();
  expiresAt.setHours(expiresAt.getHours() + hours);
  return expiresAt.toISOString();
}

/**
 * Check whether a raw `rooms.content` payload is an encrypted SyncSpace envelope.
 */
export function isEncryptedRoomPayload(raw) {
  if (!raw || typeof raw !== "string" || !raw.startsWith("{")) {
    return false;
  }
  try {
    const parsed = JSON.parse(raw);
    return Boolean(
      parsed &&
        parsed.__syncspace_enc === 1 &&
        typeof parsed.payload === "string",
    );
  } catch {
    return false;
  }
}

/**
 * Parse raw `rooms.content` from Supabase, supporting both legacy HTML strings
 * and structured SyncSpace JSON payloads.
 */
export function parseRoomContent(raw) {
  if (!raw || typeof raw !== "string") {
    return {
      mode: DEFAULT_MODE,
      language: DEFAULT_LANGUAGE,
      text: "",
      code: "",
    };
  }

  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.__syncspace === 1) {
        return {
          mode: parsed.mode === "code" ? "code" : "text",
          language:
            typeof parsed.language === "string" && parsed.language
              ? parsed.language
              : DEFAULT_LANGUAGE,
          text: typeof parsed.text === "string" ? parsed.text : "",
          code: typeof parsed.code === "string" ? parsed.code : "",
        };
      }
    } catch {
      // Fall back to treating malformed JSON as legacy plain/HTML text
    }
  }

  return {
    mode: DEFAULT_MODE,
    language: DEFAULT_LANGUAGE,
    text: raw,
    code: "",
  };
}

/**
 * Serialize room editor state into `rooms.content`.
 */
export function serializeRoomContent({ mode, language, text, code }) {
  return JSON.stringify({
    __syncspace: 1,
    mode: mode === "code" ? "code" : "text",
    language: language || DEFAULT_LANGUAGE,
    text: text || "",
    code: code || "",
  });
}

/**
 * Encrypt serialized room state with a user-provided passcode using AES.
 */
export function encryptRoomContent(state, passcode) {
  const plaintext = serializeRoomContent(state);
  const payload = CryptoJS.AES.encrypt(plaintext, passcode).toString();
  return JSON.stringify({
    __syncspace_enc: 1,
    payload,
  });
}

/**
 * Decrypt an encrypted `rooms.content` envelope using the provided passcode.
 */
export function decryptRoomContent(raw, passcode) {
  if (!passcode || !isEncryptedRoomPayload(raw)) {
    return { ok: false, error: "Invalid encrypted room payload." };
  }

  try {
    const outer = JSON.parse(raw);
    const bytes = CryptoJS.AES.decrypt(outer.payload, passcode);
    const decrypted = bytes.toString(CryptoJS.enc.Utf8);
    if (!decrypted || !decrypted.startsWith("{")) {
      return { ok: false, error: "Incorrect passcode. Please try again." };
    }
    const inner = JSON.parse(decrypted);
    if (!inner || inner.__syncspace !== 1) {
      return { ok: false, error: "Incorrect passcode. Please try again." };
    }
    return { ok: true, state: parseRoomContent(decrypted) };
  } catch {
    return { ok: false, error: "Incorrect passcode. Please try again." };
  }
}

/**
 * Measure visible character count of Quill HTML content without counting markup tags.
 */
export function getPlainTextLength(html) {
  if (!html || html === "<p><br></p>" || html === "<p></p>") {
    return 0;
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.body.textContent || "").length;
}

/**
 * Escape HTML special characters before interpolating user-supplied strings into HTML.
 */
export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
