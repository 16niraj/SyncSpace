import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "./supabaseClient";
import debounce from "lodash.debounce";
import ReactQuill from "react-quill-new";
import "react-quill-new/dist/quill.snow.css";
import {
  CODE_LANGUAGES,
  DEFAULT_LANGUAGE,
  DEFAULT_MODE,
  MAX_CONTENT_LENGTH,
  MAX_SERIALIZED_LENGTH,
  computeExpiresAt,
  decryptRoomContent,
  encryptRoomContent,
  escapeHtml,
  generateRoomId,
  getPlainTextLength,
  isEncryptedRoomPayload,
  isValidRoomId,
  parseRoomContent,
  serializeRoomContent,
  validateUploadFile,
} from "./utils/roomContent";

const CodeEditor = lazy(() => import("./components/CodeEditor"));

const THEME_STORAGE_KEY = "syncspace-theme";
const AUTOSAVE_STORAGE_KEY = "syncspace-autosave";
const SAVE_DEBOUNCE_MS = 800;
const SAVE_RATE_WINDOW_MS = 60_000;
const MAX_SAVES_PER_WINDOW = 25;
const UPLOAD_RATE_WINDOW_MS = 60_000;
const MAX_UPLOADS_PER_WINDOW = 6;

function getInitialTheme() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === "dark";
  } catch {
    return false;
  }
}

function getInitialAutoSave() {
  try {
    return localStorage.getItem(AUTOSAVE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function isWithinRateLimit(timestampsRef, windowMs, maxCount) {
  const now = Date.now();
  timestampsRef.current = timestampsRef.current.filter(
    (ts) => now - ts < windowMs,
  );
  if (timestampsRef.current.length >= maxCount) {
    return false;
  }
  timestampsRef.current.push(now);
  return true;
}

export default function Room() {
  const { roomId = "" } = useParams();
  const navigate = useNavigate();
  const validRoomId = isValidRoomId(roomId);

  const [isDark, setIsDark] = useState(getInitialTheme);
  const [mode, setMode] = useState(DEFAULT_MODE);
  const [language, setLanguage] = useState(DEFAULT_LANGUAGE);
  const [text, setText] = useState("");
  const [code, setCode] = useState("");
  const [expiry, setExpiry] = useState("1h");
  const [activeUsers, setActiveUsers] = useState(1);
  const [isLoadingRoom, setIsLoadingRoom] = useState(validRoomId);
  const [isSyncing, setIsSyncing] = useState(false);
  const [autoSave, setAutoSave] = useState(getInitialAutoSave);
  const [isUploading, setIsUploading] = useState(false);
  const [copiedType, setCopiedType] = useState(null);
  const [statusMessage, setStatusMessage] = useState(null);

  // Optional End-to-End Encryption State
  const [passcode, setPasscode] = useState("");
  const [lockedPayload, setLockedPayload] = useState(null);
  const [unlockInput, setUnlockInput] = useState("");
  const [unlockError, setUnlockError] = useState("");
  const [isPasscodeModalOpen, setIsPasscodeModalOpen] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState("");
  const [passcodeError, setPasscodeError] = useState("");

  // Join Room Modal State
  const [isJoinModalOpen, setIsJoinModalOpen] = useState(false);
  const [joinInput, setJoinInput] = useState("");
  const [joinError, setJoinError] = useState("");

  const fileInputRef = useRef(null);
  const joinInputRef = useRef(null);
  const passcodeInputRef = useRef(null);
  const copyTimeoutRef = useRef(null);
  const debouncedSaveRef = useRef(null);
  const saveTimestampsRef = useRef([]);
  const uploadTimestampsRef = useRef([]);
  const expiryRef = useRef(expiry);
  const passcodeRef = useRef(passcode);
  const lockedPayloadRef = useRef(lockedPayload);
  const activeRoomIdRef = useRef(roomId);
  const lastSavedContentRef = useRef("");
  const roomStateRef = useRef({
    mode: DEFAULT_MODE,
    language: DEFAULT_LANGUAGE,
    text: "",
    code: "",
  });

  useEffect(() => {
    expiryRef.current = expiry;
  }, [expiry]);

  useEffect(() => {
    passcodeRef.current = passcode;
  }, [passcode]);

  useEffect(() => {
    lockedPayloadRef.current = lockedPayload;
  }, [lockedPayload]);

  useEffect(() => {
    activeRoomIdRef.current = roomId;
  }, [roomId]);

  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, isDark ? "dark" : "light");
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, [isDark]);

  useEffect(() => {
    try {
      localStorage.setItem(AUTOSAVE_STORAGE_KEY, String(autoSave));
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, [autoSave]);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  // Auto-focus Join Room input when modal opens & allow Escape to close
  useEffect(() => {
    if (!isJoinModalOpen) return;
    joinInputRef.current?.focus();

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setIsJoinModalOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isJoinModalOpen]);

  // Auto-focus Passcode modal input & allow Escape to close
  useEffect(() => {
    if (!isPasscodeModalOpen) return;
    passcodeInputRef.current?.focus();

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setIsPasscodeModalOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPasscodeModalOpen]);

  const showCopiedFeedback = (type) => {
    setCopiedType(type);
    if (copyTimeoutRef.current) {
      clearTimeout(copyTimeoutRef.current);
    }
    copyTimeoutRef.current = setTimeout(() => {
      setCopiedType(null);
    }, 2000);
  };

  const applyParsedState = useCallback((parsed, rawSerialized) => {
    lastSavedContentRef.current = rawSerialized;
    roomStateRef.current = parsed;
    setMode(parsed.mode);
    setLanguage(parsed.language);
    setText(parsed.text);
    setCode(parsed.code);
  }, []);

  // Fetch initial data on roomId change
  useEffect(() => {
    if (!validRoomId) return;

    let isCancelled = false;

    const loadRoomRow = (row) => {
      const raw = row.content || "";
      if (isEncryptedRoomPayload(raw)) {
        lastSavedContentRef.current = raw;
        passcodeRef.current = "";
        setPasscode("");
        setLockedPayload(raw);
        setStatusMessage(null);
      } else {
        setLockedPayload(null);
        applyParsedState(parseRoomContent(raw), raw);
        setStatusMessage(null);
      }
    };

    const fetchInitialData = async () => {
      const { data, error } = await supabase
        .from("rooms")
        .select("content, expires_at")
        .eq("id", roomId)
        .maybeSingle();

      if (isCancelled) return;

      if (error) {
        setStatusMessage({
          type: "error",
          text: `Unable to load room: ${error.message}`,
        });
        setIsLoadingRoom(false);
        return;
      }

      if (data) {
        const isExpired =
          data.expires_at && new Date(data.expires_at) <= new Date();

        if (isExpired) {
          const freshExpiresAt = computeExpiresAt(expiryRef.current);
          const { error: resetError } = await supabase
            .from("rooms")
            .update({ content: "", expires_at: freshExpiresAt })
            .eq("id", roomId);

          if (isCancelled) return;

          if (resetError) {
            setStatusMessage({
              type: "error",
              text: `Unable to reset expired room: ${resetError.message}`,
            });
            setIsLoadingRoom(false);
            return;
          }

          setLockedPayload(null);
          setPasscode("");
          applyParsedState(parseRoomContent(""), "");
          setStatusMessage({
            type: "info",
            text: "This room had expired and was reset for a fresh session.",
          });
        } else {
          loadRoomRow(data);
        }
      } else {
        const expiresAt = computeExpiresAt(expiryRef.current);
        const { error: insertError } = await supabase
          .from("rooms")
          .insert([{ id: roomId, content: "", expires_at: expiresAt }]);

        if (isCancelled) return;

        // If another client created the room simultaneously, load its row instead
        if (insertError?.code === "23505") {
          const { data: existingRow, error: refetchError } = await supabase
            .from("rooms")
            .select("content, expires_at")
            .eq("id", roomId)
            .maybeSingle();

          if (isCancelled) return;

          if (refetchError || !existingRow) {
            setStatusMessage({
              type: "error",
              text: `Unable to load room: ${refetchError?.message ?? "Room not found"}`,
            });
            setIsLoadingRoom(false);
            return;
          }
          loadRoomRow(existingRow);
        } else if (insertError) {
          setStatusMessage({
            type: "error",
            text: `Unable to create room: ${insertError.message}`,
          });
          setIsLoadingRoom(false);
          return;
        } else {
          setLockedPayload(null);
          applyParsedState(parseRoomContent(""), "");
          setStatusMessage(null);
        }
      }

      setIsLoadingRoom(false);
      setIsSyncing(false);
    };

    fetchInitialData();

    return () => {
      isCancelled = true;
    };
  }, [roomId, validRoomId, applyParsedState]);

  // Set up Realtime Subscriptions
  useEffect(() => {
    if (!validRoomId) return;

    const channel = supabase.channel(`room_${roomId}`);

    channel
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "rooms",
          filter: `id=eq.${roomId}`,
        },
        (payload) => {
          const incomingRaw = payload.new?.content ?? "";
          if (incomingRaw === lastSavedContentRef.current) {
            return;
          }

          if (isEncryptedRoomPayload(incomingRaw)) {
            if (passcodeRef.current) {
              const result = decryptRoomContent(
                incomingRaw,
                passcodeRef.current,
              );
              if (result.ok) {
                setLockedPayload(null);
                applyParsedState(result.state, incomingRaw);
                return;
              }
              passcodeRef.current = "";
              setPasscode("");
              setStatusMessage({
                type: "info",
                text: "Room passcode was changed. Enter the new passcode to unlock.",
              });
            }
            lastSavedContentRef.current = incomingRaw;
            setLockedPayload(incomingRaw);
            return;
          }

          passcodeRef.current = "";
          setPasscode("");
          setLockedPayload(null);
          applyParsedState(parseRoomContent(incomingRaw), incomingRaw);
        },
      )
      .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState();
        setActiveUsers(Math.max(1, Object.keys(state).length));
      })
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED") {
          await channel.track({ online_at: new Date().toISOString() });
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [roomId, validRoomId, applyParsedState]);

  // Persist serialized (and optionally encrypted) room state immediately
  const persistRoomState = useCallback(
    async (targetRoomId, nextState, passcodeOverride) => {
      if (!isValidRoomId(targetRoomId) || lockedPayloadRef.current) {
        return false;
      }

      const activeCharLength =
        nextState.mode === "code"
          ? nextState.code.length
          : getPlainTextLength(nextState.text);

      if (activeCharLength > MAX_CONTENT_LENGTH) {
        setStatusMessage({
          type: "error",
          text: `Content exceeds the ${MAX_CONTENT_LENGTH.toLocaleString()} character limit and was not saved.`,
        });
        return false;
      }

      const activePasscode =
        passcodeOverride !== undefined ? passcodeOverride : passcodeRef.current;

      const serialized = activePasscode
        ? encryptRoomContent(nextState, activePasscode)
        : serializeRoomContent(nextState);

      if (serialized.length > MAX_SERIALIZED_LENGTH) {
        setStatusMessage({
          type: "error",
          text: "Total room payload exceeds the maximum storage quota and was not saved.",
        });
        return false;
      }

      if (
        !isWithinRateLimit(
          saveTimestampsRef,
          SAVE_RATE_WINDOW_MS,
          MAX_SAVES_PER_WINDOW,
        )
      ) {
        setStatusMessage({
          type: "error",
          text: "Too many saves in a short time. Please wait a few seconds before saving again.",
        });
        return false;
      }

      setIsSyncing(true);

      const { data: updatedRow, error } = await supabase
        .from("rooms")
        .update({ content: serialized })
        .eq("id", targetRoomId)
        .select("id")
        .maybeSingle();

      let saveError = error;

      if (!saveError && !updatedRow) {
        const { error: upsertError } = await supabase.from("rooms").upsert([
          {
            id: targetRoomId,
            content: serialized,
            expires_at: computeExpiresAt(expiryRef.current),
          },
        ]);
        saveError = upsertError;
      }

      if (activeRoomIdRef.current !== targetRoomId) {
        return false;
      }

      setIsSyncing(false);

      if (saveError) {
        setStatusMessage({
          type: "error",
          text: `Failed to save changes: ${saveError.message}`,
        });
        return false;
      }

      lastSavedContentRef.current = serialized;
      setStatusMessage((prev) => (prev?.type === "error" ? null : prev));
      return true;
    },
    [],
  );

  // Manage debounced database updates per room and cancel pending writes on switch/unmount
  useEffect(() => {
    const fn = debounce((targetRoomId, nextState) => {
      persistRoomState(targetRoomId, nextState);
    }, SAVE_DEBOUNCE_MS);
    debouncedSaveRef.current = fn;

    return () => {
      fn.cancel();
    };
  }, [roomId, persistRoomState]);

  const updateRoomState = (patch, options = { forceSave: false }) => {
    if (!validRoomId || lockedPayloadRef.current) return;

    const nextState = { ...roomStateRef.current, ...patch };
    roomStateRef.current = nextState;

    if ("mode" in patch) setMode(nextState.mode);
    if ("language" in patch) setLanguage(nextState.language);
    if ("text" in patch) setText(nextState.text);
    if ("code" in patch) setCode(nextState.code);

    if (options.forceSave) {
      debouncedSaveRef.current?.cancel();
      persistRoomState(roomId, nextState);
    } else if (autoSave) {
      debouncedSaveRef.current?.(roomId, nextState);
    }
  };

  const handleTextChange = (content, _delta, source) => {
    if (source !== "user") return;
    if (content === roomStateRef.current.text) return;
    updateRoomState({ text: content });
  };

  const handleCodeChange = (value) => {
    if (value === roomStateRef.current.code) return;
    updateRoomState({ code: value });
  };

  const handleModeChange = (nextMode) => {
    if (nextMode === mode) return;
    updateRoomState({ mode: nextMode });
  };

  const handleLanguageChange = (e) => {
    updateRoomState({ language: e.target.value });
  };

  const handleManualSave = () => {
    debouncedSaveRef.current?.cancel();
    persistRoomState(roomId, roomStateRef.current);
  };

  const handleExpiryChange = async (e) => {
    const nextExpiry = e.target.value;
    setExpiry(nextExpiry);

    if (!validRoomId) return;

    const { error } = await supabase
      .from("rooms")
      .update({ expires_at: computeExpiresAt(nextExpiry) })
      .eq("id", roomId);

    if (error) {
      setStatusMessage({
        type: "error",
        text: `Failed to update room expiry: ${error.message}`,
      });
    }
  };

  const copyToClipboard = async (value, type) => {
    try {
      await navigator.clipboard.writeText(value);
      showCopiedFeedback(type);
    } catch {
      setStatusMessage({
        type: "error",
        text: "Clipboard access was blocked by your browser.",
      });
    }
  };

  const handleDownloadCode = () => {
    if (!code) return;
    const langMeta = CODE_LANGUAGES.find((lang) => lang.id === language);
    const ext = langMeta?.ext ?? "txt";
    const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `syncspace-${roomId}.${ext}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  // Passcode Unlock & Management
  const handleUnlockRoom = () => {
    if (!lockedPayload) return;
    const result = decryptRoomContent(lockedPayload, unlockInput);
    if (!result.ok) {
      setUnlockError(result.error);
      return;
    }
    passcodeRef.current = unlockInput;
    setPasscode(unlockInput);
    setLockedPayload(null);
    setUnlockInput("");
    setUnlockError("");
    applyParsedState(result.state, lockedPayload);
    setStatusMessage(null);
  };

  const openPasscodeModal = () => {
    setPasscodeInput("");
    setPasscodeError("");
    setIsPasscodeModalOpen(true);
  };

  const handleApplyPasscode = async () => {
    if (passcodeInput.length < 4) {
      setPasscodeError("Passcode must be at least 4 characters.");
      return;
    }

    debouncedSaveRef.current?.cancel();
    const ok = await persistRoomState(
      roomId,
      roomStateRef.current,
      passcodeInput,
    );
    if (!ok) return;

    passcodeRef.current = passcodeInput;
    setPasscode(passcodeInput);
    setIsPasscodeModalOpen(false);
    setPasscodeInput("");
    setPasscodeError("");
    setStatusMessage({
      type: "info",
      text: "End-to-end encryption enabled for this room.",
    });
  };

  const handleRemovePasscode = async () => {
    debouncedSaveRef.current?.cancel();
    const ok = await persistRoomState(roomId, roomStateRef.current, "");
    if (!ok) return;

    passcodeRef.current = "";
    setPasscode("");
    setIsPasscodeModalOpen(false);
    setPasscodeInput("");
    setPasscodeError("");
    setStatusMessage({
      type: "info",
      text: "Encryption removed. Room content is now stored without a passcode.",
    });
  };

  // Navigation Handlers
  const handleCreateNewRoom = () => {
    debouncedSaveRef.current?.cancel();
    navigate(`/room/${generateRoomId()}`);
  };

  const handleJoinRoom = () => {
    setJoinError("");
    setIsJoinModalOpen(true);
  };

  const executeJoin = () => {
    const normalized = joinInput.trim().toUpperCase();
    if (!isValidRoomId(normalized)) {
      setJoinError("Use 3–32 characters (letters, numbers, '-' or '_').");
      return;
    }
    debouncedSaveRef.current?.cancel();
    navigate(`/room/${encodeURIComponent(normalized)}`);
    setIsJoinModalOpen(false);
    setJoinInput("");
    setJoinError("");
  };

  // File Uploads (Rich Text mode only)
  const handleFileUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const validation = validateUploadFile(file);
    if (!validation.valid) {
      setStatusMessage({
        type: "error",
        text: validation.error,
      });
      event.target.value = "";
      return;
    }

    if (
      !isWithinRateLimit(
        uploadTimestampsRef,
        UPLOAD_RATE_WINDOW_MS,
        MAX_UPLOADS_PER_WINDOW,
      )
    ) {
      setStatusMessage({
        type: "error",
        text: "Upload rate limit reached. Please wait a minute before uploading another file.",
      });
      event.target.value = "";
      return;
    }

    setIsUploading(true);
    const targetRoomId = roomId;

    try {
      const dotIndex = file.name.lastIndexOf(".");
      const fileExt = dotIndex > 0 ? file.name.slice(dotIndex) : "";
      const fileName = `${Math.random().toString(36).substring(2)}-${Date.now()}${fileExt}`;
      const filePath = `${targetRoomId}/${fileName}`;

      const { error } = await supabase.storage
        .from("room-files")
        .upload(filePath, file);

      if (error) throw error;

      const { data: publicUrlData } = supabase.storage
        .from("room-files")
        .getPublicUrl(filePath);

      if (activeRoomIdRef.current !== targetRoomId) return;

      const safeName = escapeHtml(file.name);
      const safeUrl = escapeHtml(publicUrlData.publicUrl);
      const fileLink = `<p><br><a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="color: #A875FF; text-decoration: underline;"><strong>${safeName}</strong></a><br></p>`;
      const newText = roomStateRef.current.text + fileLink;

      updateRoomState({ text: newText }, { forceSave: true });
    } catch (error) {
      setStatusMessage({
        type: "error",
        text: `Error uploading file: ${error.message}`,
      });
    } finally {
      setIsUploading(false);
      event.target.value = "";
    }
  };

  const activeCharCount = useMemo(
    () => (mode === "code" ? code.length : getPlainTextLength(text)),
    [mode, code, text],
  );
  const isOverLimit = activeCharCount > MAX_CONTENT_LENGTH;
  const isLocked = Boolean(lockedPayload);
  const isEncrypted = Boolean(passcode);
  const activeLanguageLabel =
    CODE_LANGUAGES.find((lang) => lang.id === language)?.label ?? "Code";

  const surfaceCard = isDark
    ? "bg-[#181825] border-gray-800"
    : "bg-white border-gray-200";
  const subSurface = isDark
    ? "bg-[#1E1E2E] border-gray-800"
    : "bg-[#FAFAFA] border-gray-200";
  const outlineBtn = isDark
    ? "border-gray-700 hover:bg-[#1E1E2E] text-gray-200"
    : "border-gray-200 hover:bg-gray-50 text-gray-700";

  return (
    <div
      className={`min-h-screen font-sans flex flex-col overflow-x-hidden transition-colors duration-200 ${
        isDark ? "bg-[#0F1117] text-gray-100" : "bg-[#FAFAFA] text-gray-900"
      }`}
    >
      {/* Top Navigation Bar */}
      <nav
        className={`flex flex-col sm:flex-row items-center justify-between px-4 lg:px-8 py-4 border-b gap-4 sm:gap-0 transition-colors ${surfaceCard}`}
      >
        {/* ROW 1 (Mobile): Logo & Room ID */}
        <div className="flex flex-col sm:flex-row items-center gap-3 sm:gap-12 w-full sm:w-auto justify-center sm:justify-start">
          <div
            onClick={handleCreateNewRoom}
            title="Create a new room"
            className="flex items-center gap-2 cursor-pointer"
          >
            <div
              className={`p-2 rounded-xl flex items-center justify-center ${
                isDark
                  ? "bg-[#2A2442] text-[#C084FC]"
                  : "bg-[#1E1E2E] text-white"
              }`}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path>
                <rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect>
              </svg>
            </div>
            <span
              className={`font-bold text-xl tracking-tight ${
                isDark ? "text-gray-100" : "text-gray-800"
              }`}
            >
              Sync<span className="text-[#A875FF]">Space</span>
            </span>
          </div>

          <div
            className={`flex items-center gap-2 border px-3 py-1.5 rounded-xl text-sm ${
              isDark
                ? "bg-[#1E1E2E] border-gray-700"
                : "bg-gray-50 border-gray-200"
            }`}
          >
            <span
              className={`font-medium ${isDark ? "text-gray-400" : "text-gray-500"}`}
            >
              Room ID:
            </span>
            <span className="font-bold tracking-wider">{roomId}</span>
            <button
              type="button"
              onClick={() => copyToClipboard(roomId, "id")}
              title="Copy Room ID"
              className={`cursor-pointer ml-1 transition-colors flex items-center gap-1 ${
                isDark
                  ? "text-gray-400 hover:text-gray-200"
                  : "text-gray-400 hover:text-gray-700"
              }`}
            >
              {copiedType === "id" ? (
                <span className="text-xs font-medium text-[#A875FF]">
                  Copied!
                </span>
              ) : (
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                </svg>
              )}
            </button>
            <span
              className={`h-3.5 w-px mx-0.5 ${isDark ? "bg-gray-700" : "bg-gray-200"}`}
            />
            <button
              type="button"
              onClick={() => copyToClipboard(window.location.href, "url")}
              title="Copy shareable room link"
              className={`cursor-pointer transition-colors flex items-center gap-1 ${
                isDark
                  ? "text-gray-400 hover:text-gray-200"
                  : "text-gray-400 hover:text-gray-700"
              }`}
            >
              {copiedType === "url" ? (
                <span className="text-xs font-medium text-[#A875FF]">
                  Link copied!
                </span>
              ) : (
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path>
                  <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path>
                </svg>
              )}
            </button>
          </div>
        </div>

        {/* Action Buttons Container */}
        <div className="flex flex-col sm:flex-row items-center gap-3 w-full sm:w-auto mt-2 sm:mt-0">
          {/* ROW 2 (Mobile): Create Room & Join Room */}
          <div className="flex flex-row items-center justify-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleCreateNewRoom}
              className={`cursor-pointer flex items-center justify-center gap-1.5 px-3 py-2 border rounded-xl transition-colors text-sm flex-1 sm:flex-none ${outlineBtn}`}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="12" y1="5" x2="12" y2="19"></line>
                <line x1="5" y1="12" x2="19" y2="12"></line>
              </svg>
              Create Room
            </button>

            <button
              type="button"
              onClick={handleJoinRoom}
              className={`cursor-pointer flex items-center justify-center gap-1.5 px-3 py-2 border rounded-xl transition-colors text-sm flex-1 sm:flex-none ${outlineBtn}`}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"></path>
                <polyline points="10 17 15 12 10 7"></polyline>
                <line x1="15" y1="12" x2="3" y2="12"></line>
              </svg>
              Join Room
            </button>
          </div>

          {/* ROW 3 (Mobile): Save, Time, Auto-Save, Theme Toggle */}
          <div className="flex flex-row items-center justify-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleManualSave}
              disabled={isSyncing || isLoadingRoom || isLocked || !validRoomId}
              className="cursor-pointer flex items-center justify-center gap-1.5 px-4 py-2 bg-[#5F6368] hover:bg-[#4a4d51] disabled:opacity-60 disabled:cursor-not-allowed text-white rounded-xl transition-colors text-sm"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path>
                <polyline points="17 21 17 13 7 13 7 21"></polyline>
                <polyline points="7 3 7 8 15 8"></polyline>
              </svg>
              {isSyncing ? "Saving.." : "Save"}
            </button>

            <select
              value={expiry}
              onChange={handleExpiryChange}
              disabled={!validRoomId}
              aria-label="Room expiration time"
              className={`cursor-pointer flex items-center gap-2 px-2 sm:px-4 py-2 border rounded-xl transition-colors text-sm ${
                isDark
                  ? "bg-[#181825] border-gray-700 hover:bg-[#1E1E2E] text-gray-200"
                  : "bg-white border-gray-200 hover:bg-gray-50 text-gray-700"
              }`}
            >
              <option value="1h">1 Hour</option>
              <option value="3h">3 Hours</option>
              <option value="6h">6 Hours</option>
            </select>

            <label className="flex items-center gap-1.5 ml-1 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSave}
                onChange={() => setAutoSave((prev) => !prev)}
                className="w-4 h-4 text-[#A875FF] rounded border-gray-300 focus:ring-[#A875FF] accent-[#A875FF] cursor-pointer"
              />
              <span
                className={`text-sm ${isDark ? "text-gray-300" : "text-gray-700"}`}
              >
                Auto-Save
              </span>
            </label>

            {/* Light / Dark Theme Toggle */}
            <button
              type="button"
              onClick={() => setIsDark((prev) => !prev)}
              aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
              title={isDark ? "Switch to light mode" : "Switch to dark mode"}
              className={`cursor-pointer p-2 border rounded-xl transition-colors flex items-center justify-center ${outlineBtn}`}
            >
              {isDark ? (
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="text-amber-300"
                >
                  <circle cx="12" cy="12" r="5"></circle>
                  <line x1="12" y1="1" x2="12" y2="3"></line>
                  <line x1="12" y1="21" x2="12" y2="23"></line>
                  <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line>
                  <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line>
                  <line x1="1" y1="12" x2="3" y2="12"></line>
                  <line x1="21" y1="12" x2="23" y2="12"></line>
                  <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line>
                  <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>
                </svg>
              ) : (
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
                </svg>
              )}
            </button>
          </div>
        </div>
      </nav>

      {/* Main Content Area */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 py-6 sm:py-12 flex flex-col items-center">
        <h1
          className={`text-3xl sm:text-5xl font-bold mb-2 tracking-tight text-center ${
            isDark ? "text-gray-100" : "text-gray-900"
          }`}
        >
          Hi there, <span className="text-[#A875FF]">Welcome</span>
        </h1>
        <h2
          className={`text-lg sm:text-2xl font-bold mb-6 sm:mb-10 text-center ${
            isDark ? "text-gray-300" : "text-gray-800"
          }`}
        >
          What would you like to paste?
        </h2>

        {!validRoomId && (
          <div
            role="alert"
            className={`w-full mb-4 px-4 py-3 rounded-xl border text-xs sm:text-sm flex items-center justify-between gap-3 ${
              isDark
                ? "bg-red-950/60 border-red-800 text-red-200"
                : "bg-red-50 border-red-200 text-red-700"
            }`}
          >
            <span>
              Invalid room ID &quot;{roomId}&quot;. Room IDs must be 3–32
              characters using letters, numbers, &quot;-&quot; or &quot;_&quot;.
            </span>
            <button
              type="button"
              onClick={handleCreateNewRoom}
              className="cursor-pointer font-semibold underline shrink-0"
            >
              Create Valid Room
            </button>
          </div>
        )}

        {statusMessage && (
          <div
            role="alert"
            className={`w-full mb-4 px-4 py-3 rounded-xl border text-xs sm:text-sm flex items-center justify-between gap-3 ${
              statusMessage.type === "error"
                ? isDark
                  ? "bg-red-950/60 border-red-800 text-red-200"
                  : "bg-red-50 border-red-200 text-red-700"
                : isDark
                  ? "bg-purple-950/50 border-purple-800 text-purple-200"
                  : "bg-purple-50 border-purple-200 text-purple-800"
            }`}
          >
            <span>{statusMessage.text}</span>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              aria-label="Dismiss message"
              className="cursor-pointer opacity-70 hover:opacity-100 font-bold"
            >
              ✕
            </button>
          </div>
        )}

        {/* Editor Container */}
        <div
          className={`w-full border rounded-2xl shadow-sm overflow-hidden flex flex-col transition-colors ${surfaceCard}`}
        >
          {/* Editor Mode & Tools Header */}
          <div
            className={`border-b px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 ${subSurface}`}
          >
            <div className="flex flex-wrap items-center gap-2">
              {/* Rich Text / Code Switcher */}
              <div
                role="tablist"
                aria-label="Editor mode"
                className={`inline-flex items-center p-1 rounded-xl border ${
                  isDark
                    ? "bg-[#141420] border-gray-800"
                    : "bg-gray-100 border-gray-200"
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "text"}
                  disabled={isLocked || !validRoomId}
                  onClick={() => handleModeChange("text")}
                  className={`cursor-pointer disabled:opacity-50 flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs sm:text-sm font-medium transition-all ${
                    mode === "text"
                      ? isDark
                        ? "bg-[#26263A] text-gray-100 shadow-xs"
                        : "bg-white text-gray-900 shadow-xs"
                      : isDark
                        ? "text-gray-400 hover:text-gray-200"
                        : "text-gray-500 hover:text-gray-800"
                  }`}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={mode === "text" ? "text-[#A875FF]" : ""}
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                    <polyline points="14 2 14 8 20 8"></polyline>
                    <line x1="16" y1="13" x2="8" y2="13"></line>
                    <line x1="16" y1="17" x2="8" y2="17"></line>
                  </svg>
                  Rich Text
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "code"}
                  disabled={isLocked || !validRoomId}
                  onClick={() => handleModeChange("code")}
                  className={`cursor-pointer disabled:opacity-50 flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs sm:text-sm font-medium transition-all ${
                    mode === "code"
                      ? isDark
                        ? "bg-[#26263A] text-gray-100 shadow-xs"
                        : "bg-white text-gray-900 shadow-xs"
                      : isDark
                        ? "text-gray-400 hover:text-gray-200"
                        : "text-gray-500 hover:text-gray-800"
                  }`}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={mode === "code" ? "text-[#A875FF]" : ""}
                  >
                    <polyline points="16 18 22 12 16 6"></polyline>
                    <polyline points="8 6 2 12 8 18"></polyline>
                  </svg>
                  Code
                </button>
              </div>

              {/* Code Mode Controls */}
              {mode === "code" && !isLocked && (
                <>
                  <select
                    value={language}
                    onChange={handleLanguageChange}
                    aria-label="Programming language"
                    className={`cursor-pointer px-2.5 py-1.5 border rounded-xl text-xs sm:text-sm focus:border-[#A875FF] outline-none transition-colors ${
                      isDark
                        ? "bg-[#181825] border-gray-700 hover:bg-[#26263A] text-gray-200"
                        : "bg-white border-gray-200 hover:bg-gray-50 text-gray-700"
                    }`}
                  >
                    {CODE_LANGUAGES.map((lang) => (
                      <option key={lang.id} value={lang.id}>
                        {lang.label}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => copyToClipboard(code, "code")}
                    disabled={code.length === 0}
                    className={`cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 px-2.5 py-1.5 border rounded-xl text-xs sm:text-sm transition-colors ${
                      isDark
                        ? "bg-[#181825] border-gray-700 hover:bg-[#26263A] text-gray-200"
                        : "bg-white border-gray-200 hover:bg-gray-50 text-gray-700"
                    }`}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect
                        x="9"
                        y="9"
                        width="13"
                        height="13"
                        rx="2"
                        ry="2"
                      ></rect>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                    </svg>
                    {copiedType === "code" ? (
                      <span className="text-[#A875FF] font-medium">
                        Copied!
                      </span>
                    ) : (
                      <span>Copy Code</span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadCode}
                    disabled={code.length === 0}
                    title="Download code snippet"
                    className={`cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 px-2.5 py-1.5 border rounded-xl text-xs sm:text-sm transition-colors ${
                      isDark
                        ? "bg-[#181825] border-gray-700 hover:bg-[#26263A] text-gray-200"
                        : "bg-white border-gray-200 hover:bg-gray-50 text-gray-700"
                    }`}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                      <polyline points="7 10 12 15 17 10"></polyline>
                      <line x1="12" y1="15" x2="12" y2="3"></line>
                    </svg>
                    <span>Download</span>
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              {/* Optional End-to-End Encryption Toggle */}
              <button
                type="button"
                onClick={openPasscodeModal}
                disabled={isLoadingRoom || isLocked || !validRoomId}
                title={
                  isEncrypted
                    ? "Room is encrypted (click to manage passcode)"
                    : "Encrypt room with a passcode"
                }
                className={`cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 px-2.5 py-1 border rounded-full text-[11px] sm:text-xs font-medium transition-colors ${
                  isEncrypted
                    ? isDark
                      ? "bg-purple-950/60 text-purple-300 border-purple-700"
                      : "bg-purple-50 text-[#7E22CE] border-purple-200"
                    : isDark
                      ? "bg-[#181825] border-gray-700 text-gray-300 hover:bg-[#26263A]"
                      : "bg-white border-gray-200 text-gray-600 hover:bg-gray-50"
                }`}
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {isEncrypted ? (
                    <>
                      <rect
                        x="3"
                        y="11"
                        width="18"
                        height="11"
                        rx="2"
                        ry="2"
                      ></rect>
                      <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                    </>
                  ) : (
                    <>
                      <rect
                        x="3"
                        y="11"
                        width="18"
                        height="11"
                        rx="2"
                        ry="2"
                      ></rect>
                      <path d="M7 11V7a5 5 0 0 1 9.9-1"></path>
                    </>
                  )}
                </svg>
                <span>{isEncrypted ? "Encrypted" : "Encrypt"}</span>
              </button>

              {/* Active Users Badge */}
              <div
                className={`flex items-center gap-2 px-2.5 py-1 rounded-full text-[11px] sm:text-xs font-medium border ${
                  isDark
                    ? "bg-emerald-950/60 text-emerald-300 border-emerald-800/70"
                    : "bg-emerald-50 text-emerald-600 border-emerald-100"
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full bg-emerald-500 ${activeUsers > 0 ? "animate-pulse" : ""}`}
                />
                <span className="hidden sm:inline">{activeUsers} Active</span>
                <span className="sm:hidden">{activeUsers}</span>
              </div>
            </div>
          </div>

          {/* Active Editor / Loading / Locked View */}
          <div className="w-full h-[400px] sm:h-[500px] flex flex-col">
            {!validRoomId ? (
              <div
                className={`flex-1 flex items-center justify-center text-sm px-4 text-center ${
                  isDark ? "text-gray-400" : "text-gray-500"
                }`}
              >
                Create or join a valid room to start sharing.
              </div>
            ) : isLoadingRoom ? (
              <div
                className={`flex-1 flex items-center justify-center text-sm ${
                  isDark ? "text-gray-400" : "text-gray-500"
                }`}
              >
                Loading room...
              </div>
            ) : isLocked ? (
              <div className="flex-1 flex items-center justify-center px-4">
                <div
                  className={`w-full max-w-sm p-6 rounded-2xl border text-center ${subSurface}`}
                >
                  <div className="mx-auto mb-3 w-10 h-10 rounded-xl bg-[#A875FF]/15 text-[#A875FF] flex items-center justify-center">
                    <svg
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect
                        x="3"
                        y="11"
                        width="18"
                        height="11"
                        rx="2"
                        ry="2"
                      ></rect>
                      <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                    </svg>
                  </div>
                  <h3 className="font-bold text-lg mb-1">Encrypted Room</h3>
                  <p
                    className={`text-xs sm:text-sm mb-4 ${
                      isDark ? "text-gray-400" : "text-gray-500"
                    }`}
                  >
                    Enter the room passcode to decrypt and view its content.
                  </p>
                  <input
                    type="password"
                    placeholder="Enter passcode"
                    value={unlockInput}
                    onChange={(e) => {
                      setUnlockInput(e.target.value);
                      setUnlockError("");
                    }}
                    onKeyDown={(e) => e.key === "Enter" && handleUnlockRoom()}
                    className={`w-full text-center border rounded-xl py-2.5 px-3 text-sm mb-2 focus:border-[#A875FF] outline-none ${
                      isDark
                        ? "bg-[#181825] border-gray-700 text-gray-100 placeholder-gray-500"
                        : "bg-white border-gray-200 text-gray-900"
                    }`}
                  />
                  {unlockError && (
                    <p className="text-xs text-red-500 mb-3">{unlockError}</p>
                  )}
                  <button
                    type="button"
                    onClick={handleUnlockRoom}
                    disabled={unlockInput.length === 0}
                    className="cursor-pointer disabled:opacity-50 w-full mt-2 bg-[#A875FF] hover:bg-[#9358FA] text-white py-2.5 rounded-xl font-semibold text-sm transition-colors"
                  >
                    Unlock Room
                  </button>
                </div>
              </div>
            ) : mode === "code" ? (
              <Suspense
                fallback={
                  <div
                    className={`flex-1 flex items-center justify-center text-sm ${
                      isDark ? "text-gray-400" : "text-gray-500"
                    }`}
                  >
                    Loading code editor...
                  </div>
                }
              >
                <CodeEditor
                  value={code}
                  language={language}
                  onChange={handleCodeChange}
                  isDark={isDark}
                />
              </Suspense>
            ) : (
              <ReactQuill
                theme="snow"
                value={text}
                onChange={handleTextChange}
                placeholder="Start typing, pasting, or uploading files..."
                className={`flex-1 h-full flex flex-col overflow-hidden [&_.ql-toolbar]:border-x-0 [&_.ql-toolbar]:border-t-0 [&_.ql-container]:border-0 [&_.ql-container]:flex-1 [&_.ql-container]:overflow-y-auto [&_.ql-editor]:text-base [&_.ql-editor]:font-sans ${
                  isDark
                    ? "syncspace-quill-dark [&_.ql-editor]:text-gray-200"
                    : "[&_.ql-toolbar]:border-gray-200 [&_.ql-editor]:text-gray-700"
                }`}
              />
            )}
          </div>

          {/* Editor Footer */}
          <div
            className={`border-t px-4 sm:px-6 py-3 sm:py-4 flex flex-col sm:flex-row justify-between items-center text-xs sm:text-sm gap-3 ${subSurface} ${
              isDark ? "text-gray-400" : "text-gray-500"
            }`}
          >
            {mode === "text" && !isLocked && validRoomId ? (
              <>
                <input
                  type="file"
                  ref={fileInputRef}
                  className="hidden"
                  onChange={handleFileUpload}
                />

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploading || isLoadingRoom}
                  className={`flex items-center justify-center w-full sm:w-auto gap-2 transition-colors ${
                    isUploading
                      ? "text-[#A875FF] animate-pulse cursor-wait"
                      : isDark
                        ? "hover:text-gray-200 cursor-pointer"
                        : "hover:text-gray-800 cursor-pointer"
                  }`}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
                  </svg>
                  {isUploading ? "Uploading file..." : "Attach File (Max 5MB)"}
                </button>
              </>
            ) : (
              <span className="text-center sm:text-left">
                {isLocked
                  ? "Client-side AES encrypted"
                  : `${activeLanguageLabel} • Press Tab to indent`}
              </span>
            )}

            <span
              className={`font-mono text-[10px] sm:text-sm ${
                isOverLimit
                  ? isDark
                    ? "text-red-400 font-semibold"
                    : "text-red-600 font-semibold"
                  : ""
              }`}
            >
              {activeCharCount.toLocaleString()}/
              {MAX_CONTENT_LENGTH.toLocaleString()} characters
            </span>
          </div>
        </div>
      </main>

      {/* Join Room Modal Overlay */}
      {isJoinModalOpen && (
        <div
          onClick={() => setIsJoinModalOpen(false)}
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 px-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`p-6 sm:p-8 rounded-2xl w-full max-w-sm shadow-xl relative border ${
              isDark
                ? "bg-[#181825] border-gray-800 text-gray-100"
                : "bg-white border-transparent text-gray-900"
            }`}
          >
            <button
              type="button"
              onClick={() => setIsJoinModalOpen(false)}
              aria-label="Close modal"
              className={`cursor-pointer absolute top-4 right-4 ${
                isDark
                  ? "text-gray-400 hover:text-gray-200"
                  : "text-gray-400 hover:text-gray-600"
              }`}
            >
              ✕
            </button>
            <h2 className="text-xl sm:text-2xl font-bold mb-2">Join a Room</h2>
            <p
              className={`mb-6 text-xs sm:text-sm ${
                isDark ? "text-gray-400" : "text-gray-500"
              }`}
            >
              Enter a room code to join and collaborate.
            </p>

            <input
              ref={joinInputRef}
              type="text"
              placeholder="E.G. A1B2C3"
              value={joinInput}
              onChange={(e) => {
                setJoinInput(e.target.value.toUpperCase());
                setJoinError("");
              }}
              onKeyDown={(e) => e.key === "Enter" && executeJoin()}
              className={`w-full text-center border-2 rounded-xl py-3 sm:py-4 font-bold text-base sm:text-lg mb-2 focus:border-[#A875FF] outline-none tracking-wider ${
                isDark
                  ? "bg-[#1E1E2E] border-gray-700 text-gray-100 placeholder-gray-500"
                  : "bg-white border-gray-200 text-gray-900"
              }`}
            />
            {joinError && (
              <p className="text-xs text-red-500 text-center mb-3">
                {joinError}
              </p>
            )}

            <button
              type="button"
              onClick={executeJoin}
              disabled={joinInput.trim().length === 0}
              className="cursor-pointer mt-4 disabled:opacity-50 disabled:cursor-not-allowed w-full bg-[#5F6368] hover:bg-[#4a4d51] text-white py-3 rounded-xl font-bold transition-all text-sm sm:text-base"
            >
              Join Now
            </button>
          </div>
        </div>
      )}

      {/* Room Encryption Passcode Modal */}
      {isPasscodeModalOpen && (
        <div
          onClick={() => setIsPasscodeModalOpen(false)}
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 px-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`p-6 sm:p-8 rounded-2xl w-full max-w-sm shadow-xl relative border ${
              isDark
                ? "bg-[#181825] border-gray-800 text-gray-100"
                : "bg-white border-transparent text-gray-900"
            }`}
          >
            <button
              type="button"
              onClick={() => setIsPasscodeModalOpen(false)}
              aria-label="Close modal"
              className={`cursor-pointer absolute top-4 right-4 ${
                isDark
                  ? "text-gray-400 hover:text-gray-200"
                  : "text-gray-400 hover:text-gray-600"
              }`}
            >
              ✕
            </button>
            <h2 className="text-xl font-bold mb-2">
              {isEncrypted ? "Manage Encryption" : "Encrypt Room"}
            </h2>
            <p
              className={`mb-5 text-xs sm:text-sm ${
                isDark ? "text-gray-400" : "text-gray-500"
              }`}
            >
              {isEncrypted
                ? "Set a new passcode or remove encryption for this room."
                : "Content is encrypted in your browser before syncing. Collaborators will need this passcode."}
            </p>

            <input
              ref={passcodeInputRef}
              type="password"
              placeholder="Enter passcode (min 4 characters)"
              value={passcodeInput}
              onChange={(e) => {
                setPasscodeInput(e.target.value);
                setPasscodeError("");
              }}
              onKeyDown={(e) => e.key === "Enter" && handleApplyPasscode()}
              className={`w-full text-center border-2 rounded-xl py-3 font-medium text-sm sm:text-base mb-2 focus:border-[#A875FF] outline-none ${
                isDark
                  ? "bg-[#1E1E2E] border-gray-700 text-gray-100 placeholder-gray-500"
                  : "bg-white border-gray-200 text-gray-900"
              }`}
            />
            {passcodeError && (
              <p className="text-xs text-red-500 text-center mb-2">
                {passcodeError}
              </p>
            )}

            <div className="flex flex-col gap-2 mt-4">
              <button
                type="button"
                onClick={handleApplyPasscode}
                disabled={passcodeInput.length === 0 || isSyncing}
                className="cursor-pointer disabled:opacity-50 w-full bg-[#A875FF] hover:bg-[#9358FA] text-white py-2.5 rounded-xl font-bold transition-all text-sm"
              >
                {isEncrypted ? "Update Passcode" : "Enable Encryption"}
              </button>
              {isEncrypted && (
                <button
                  type="button"
                  onClick={handleRemovePasscode}
                  disabled={isSyncing}
                  className={`cursor-pointer w-full py-2.5 rounded-xl font-semibold text-sm border transition-colors ${outlineBtn}`}
                >
                  Remove Passcode
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
