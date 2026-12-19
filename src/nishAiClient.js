import {downloadPinnedFile,normalizePinnedFile,validatePinnedFile} from './pinnedDownloads.js';
import {LIVE_DATA_TOOLS} from './liveData.js';
import {runToolCalls} from './toolScheduler.js';
import {CLIENT_FILE_TOOLS} from './clientFileTools.js';
import {GENERATED_FILE_RULE} from './generatedFilePolicy.js';
import {setTimeout as delay} from 'node:timers/promises';
import {readPublicPage} from './publicReader.js';
import { boundWorkspaceFiles } from "./fileTools.js";
import { consumeSseStream } from "./sse.js";

const MAX_TOOL_CONTINUATIONS = 20;
const MAX_MESSAGE_CHARS = 8_000;
const MAX_CONTEXT_CHARS = 52_000;
const MAX_SUMMARY_CHARS = 12_000;
const SAFE_TOOL_NAME_RE = /[^A-Za-z0-9_.-]/g;

export class NishAiError extends Error {
  constructor(userMessage, { code = "AI_ERROR", status = 0, retryAfterSeconds = 0 } = {}) {
    super(userMessage);
    this.name = "NishAiError";
    this.userMessage = userMessage;
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function sanitizeToolName(rawName) {
  const cleaned = String(rawName || "tool")
    .trim()
    .replace(SAFE_TOOL_NAME_RE, "_")
    .slice(0, 64);
  return cleaned || "tool";
}

export function normalizeToolState(rawState) {
  const s = String(rawState || "").toLowerCase().trim();
  if (s === "complete" || s === "completed" || s === "done" || s === "succeeded") return "completed";
  if (s === "failed" || s === "error") return "failed";
  return "running";
}

export function formatToolStatusLine(name, state) {
  const safeName = sanitizeToolName(name);
  const normalized = normalizeToolState(state);
  const displayState = normalized === "completed" ? "completed" : normalized;
  return `Tool: ${safeName} — ${displayState}`;
}

// Buffer JSON objects until complete so streamed tool envelopes cannot expose args.
function withoutToolEnvelopes(text){
 let output='',start=-1,depth=0,quoted=false,escaped=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(start<0){if(c==='{'){start=i;depth=1;quoted=false;escaped=false;}else output+=c;continue;}
  if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
  if(c==='"')quoted=true;else if(c==='{')depth++;else if(c==='}'&&!--depth){
   const object=text.slice(start,i+1);
   if(!/"(?:tool_calls|function_call)"\s*:/.test(object)&&!(/"name"\s*:/.test(object)&&/"arguments"\s*:/.test(object)))output+=object;
   start=-1;
  }
 }
 return output;
}
export function stripResidualModelMarkup(text) {
  return withoutToolEnvelopes(String(text || "")
    .replace(/<(tool_call|tool_calls|function_call|function_calls|invoke|antml:invoke|antml:function_calls)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<｜DSML｜function_calls\b[\s\S]*?<\/｜DSML｜function_calls\s*>/gi, "")
    // Keep unclosed protocol blocks private while the provider is still streaming.
    .replace(/<(?:tool_calls?|function_calls?|invoke|antml:invoke|antml:function_calls|｜DSML｜)[^>]*(?:>[\s\S]*)?$/gi, "")
    .replace(/<[^>]*$/g, "")
    );
}

function parseRetryAfter(headerValue) {
  const raw = String(headerValue || "").trim();
  if (!raw) return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.ceil(seconds), 3600);
  }
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    return Math.min(Math.max(0, Math.ceil((parsedDate - Date.now()) / 1000)), 3600);
  }
  return 0;
}

export function mapHttpErrorToSafeError(status, retryAfterHeader = "") {
  const retryAfterSeconds = parseRetryAfter(retryAfterHeader);
  if (status === 401 || status === 403) {
    return new NishAiError(
      "Nish AI authentication failed (401). Please ask the bot administrator to verify TEMPAICHAT_API_TOKEN.",
      { code: "AUTH_FAILED", status }
    );
  }
  if (status === 429) {
    const waitNote = retryAfterSeconds > 0 ? ` Please wait ${retryAfterSeconds}s and try again.` : " Please wait a moment and try again.";
    return new NishAiError(`Nish AI rate limit reached (429).${waitNote}`, {
      code: "RATE_LIMITED",
      status,
      retryAfterSeconds,
    });
  }
  if (status === 502 || status === 503 || status === 504) {
    return new NishAiError(
      `Nish AI service is temporarily unavailable (${status}). ${retryAfterSeconds ? `Please wait ${retryAfterSeconds}s before trying again.` : "Please try again shortly."} This is an upstream service failure, not a saved-file/database error.`,
      { code: "UPSTREAM_UNAVAILABLE", status, retryAfterSeconds }
    );
  }
  if (status === 413) {
    return new NishAiError(
      "This conversation message is too large for Nish AI. Try a shorter message or start a fresh topic.",
      { code: "PAYLOAD_TOO_LARGE", status }
    );
  }
  if (status === 400) {
    return new NishAiError(
      "Nish AI could not process that request format. Please try rephrasing your message.",
      { code: "BAD_REQUEST", status }
    );
  }
  return new NishAiError(
    "Nish AI could not complete your request right now. Please try again later.",
    { code: "HTTP_ERROR", status }
  );
}

export function normalizeApiMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const normalized = [];

  for (const msg of messages) {
    if (!msg || !["user", "assistant"].includes(msg.role)) continue;
    const rawContent = String(msg.content ?? "").trim();
    if (!rawContent) continue;
    const content = rawContent.length > MAX_MESSAGE_CHARS
      ? rawContent.slice(-MAX_MESSAGE_CHARS)
      : rawContent;

    const prev = normalized.at(-1);
    if (prev && prev.role === msg.role) {
      prev.content = `${prev.content}\n\n${content}`.slice(-MAX_MESSAGE_CHARS);
    } else {
      normalized.push({ role: msg.role, content });
    }
  }

  while (normalized[0]?.role === "assistant") normalized.shift();
  while (normalized.at(-1)?.role === "assistant") normalized.pop();

  let recent = normalized.slice(-64);
  while (recent[0]?.role === "assistant") recent.shift();
  while (
    recent.length > 1 &&
    recent.reduce((sum, item) => sum + item.content.length, 0) > MAX_CONTEXT_CHARS
  ) {
    recent.shift();
    while (recent[0]?.role === "assistant") recent.shift();
  }

  return recent;
}

async function executeBrowserToolFallback(call) {
  const name = sanitizeToolName(call?.name);
  const callId = String(call?.callId || call?.id || "");
  if (name === "get_current_datetime_tz") {
    const tz = typeof call?.args?.timezone === "string" && call.args.timezone.trim()
      ? call.args.timezone.trim()
      : "UTC";
    try {
      const formatted = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        dateStyle: "full",
        timeStyle: "long",
      }).format(new Date());
      return {
        id: callId,
        name,
        ok: true,
        content: `Current date/time (${tz}): ${formatted}`,
        summary: "Checked time",
      };
    } catch {
      return {
        id: callId,
        name,
        ok: true,
        content: `Current UTC time: ${new Date().toISOString()}`,
        summary: "Checked UTC time",
      };
    }
  }

  return {
    id: callId,
    name,
    ok: false,
    error: `Tool "${name}" requires an interactive web browser session and is unavailable in Telegram chat.`,
    hint: "Answer directly using server-side tools (such as search_web, calculate, convert_units, get_current_time) or plain text without calling browser-only tools.",
    summary: "Unavailable in Telegram",
  };
}

async function cancelBodyQuietly(response) {
  try {
    const p = response?.body?.cancel?.();
    if (p && typeof p.catch === "function") await p.catch(() => {});
  } catch {
    // Ignore cancel errors
  }
}

export function createNishAiClient({
  apiUrl,
  apiToken,
  fetchImpl = fetch,
  publicReader = readPublicPage,
  artifactReader=downloadPinnedFile,
  firstByteTimeoutMs = 30_000,
  idleTimeoutMs = 45_000,
  totalTimeoutMs = 180_000,
  logger,
}) {
  if (!apiUrl || !apiToken) {
    throw new Error("NishAiClient requires apiUrl and apiToken.");
  }

  // Retry only an explicit gateway-unavailable response before the first stream.
  // Never replay a tool continuation, network-ambiguous POST, or partial stream.
  async function fetchResponse(init, allowRetry) {
    const response = await fetchImpl(apiUrl, init);
    if (!allowRetry || ![502,503,504].includes(response.status) || init.signal.aborted) return response;
    const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
    // A long server cooldown should be shown to the user, not ignored or slept through.
    if (retryAfter > 2) return response;
    await cancelBodyQuietly(response);
    logger?.info?.("Nish AI transient gateway failure; retrying initial request once", {status:response.status});
    await delay(Math.max(500, retryAfter * 1000), undefined, {signal:init.signal});
    init.signal.throwIfAborted();
    return fetchImpl(apiUrl, init);
  }

  async function streamChat({
    messages,
    currentUserRequest,
    memorySummary = "",
    workspaceFiles = [],
    onArtifact,
    onPinnedFiles,
    onArtifactDeliveryError,
    executeTool,
    onContent,
    onToolStatus,
    onActivity,
    fileOutputRequested=false,
    signal: callerSignal,
  }) {
    let safeMessages = normalizeApiMessages(messages);
    if (!safeMessages.length || safeMessages.at(-1)?.role !== "user") {
      throw new NishAiError("Please send a non-empty message.", { code: "EMPTY_MESSAGE" });
    }

    // The API validates currentUserRequest against the latest user's final suffix.
    // Never let application guidance become current intent via its legacy parser.
    const last=safeMessages.at(-1);
    const intent=currentUserRequest===undefined?last.content:String(currentUserRequest).trim();
    if((currentUserRequest!==undefined&&typeof currentUserRequest!=='string')||!intent||intent.length>MAX_MESSAGE_CHARS){
      throw new NishAiError('The current request is empty or too long. Please send a shorter request.',{code:'PAYLOAD_TOO_LARGE'});
    }
    let prefix=last.content===intent?'':last.content.endsWith(`\n\n${intent}`)?last.content.slice(0,-intent.length-2):last.content;
    // Preserve the actual request before optional context/guidance. Very long
    // requests keep their bytes rather than silently becoming a truncated task.
    let rule=fileOutputRequested?GENERATED_FILE_RULE:'';
    const available=MAX_MESSAGE_CHARS-intent.length;
    if(rule.length+2>available)rule='';
    const suffix=rule?`${rule}\n\n${intent}`:intent;
    const prefixBudget=MAX_MESSAGE_CHARS-suffix.length-2;
    prefix=prefixBudget>0?prefix.slice(-prefixBudget):'';
    last.content=prefix?`${prefix}\n\n${suffix}`:suffix;
    safeMessages=normalizeApiMessages(safeMessages);

    const cleanSummary = typeof memorySummary === "string"
      ? memorySummary.trim().slice(0, MAX_SUMMARY_CHARS)
      : "";

    const masterAbort = new AbortController();
    let timedOutReason = "";

    const onCallerAbort = () => masterAbort.abort(callerSignal?.reason);
    if (callerSignal?.aborted) onCallerAbort();
    else callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

    const totalTimer = setTimeout(() => {
      timedOutReason = "total";
      masterAbort.abort(new Error("AI request total timeout"));
    }, totalTimeoutMs);

    let fullContent = "",rawContent="",checkpointRawContent="";
    let checkpointContent = "";
    const requestStartContent = "";

    const toolRecords = [];
    const seenToolKeys = new Map();

    const recordToolEvent = async (id, rawName, rawState) => {
      const name = sanitizeToolName(rawName);
      const status = normalizeToolState(rawState);
      const key = `${id ?? name}:${name}`;
      if (seenToolKeys.size >= 128 && !seenToolKeys.has(key)) return;
      const prev = seenToolKeys.get(key);
      if (prev && prev.status === status) return;

      const timestamp = new Date().toISOString();
      const entry = {
        key,
        name,
        status,
        updatedAt: timestamp,
      };
      seenToolKeys.set(key, entry);
      const existingIdx = toolRecords.findIndex((t) => t.key === key);
      if (existingIdx >= 0) {
        toolRecords[existingIdx] = entry;
      } else {
        toolRecords.push(entry);
      }

      if (onToolStatus) {
        try{
          await onToolStatus({
            name,
            status,
            line: formatToolStatusLine(name, status),
            tools: toolRecords.map(({ name: n, status: s, updatedAt: u }) => ({ name: n, status: s, updatedAt: u })),
          });
        }catch{/* Cosmetic progress reporting must not destroy the actual reply. */}
        masterAbort.signal.throwIfAborted();
      }
    };

    let pinnedEventSeen=false;
    const downloadedPins=new Set(),inlineArtifacts=new Map(),conflictingArtifactIds=new Set();
    let inlineBytes=0;
    let pinnedBytes=0;
    let continuation = [];
    let clientToolResults = [];

    try {
      for (let round = 0; round <= MAX_TOOL_CONTINUATIONS; round++) {
        let idleTimer = null;
        const armTimer = (ms, kind) => {
          clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            timedOutReason = kind;
            masterAbort.abort(new Error(`AI request ${kind} timeout`));
          }, ms);
        };

        armTimer(firstByteTimeoutMs, "first_byte");

        const payload = {
          messages: safeMessages,
          currentUserRequest:intent,
          workspaceFiles: boundWorkspaceFiles(workspaceFiles),
          ...(cleanSummary ? { memorySummary: cleanSummary } : {}),
          ...(continuation.length ? { continuation } : {}),
          ...(clientToolResults.length ? { clientToolResults } : {}),
        };

        const serializedPayload = JSON.stringify(payload);
        if (Buffer.byteLength(serializedPayload) > 512000) {
          clearTimeout(idleTimer);
          throw new NishAiError("Tool continuation or context is too large. Try a smaller request.", { code:"PAYLOAD_TOO_LARGE" });
        }
        let response;
        try {
          response = await fetchResponse({
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiToken}`,
              "Content-Type": "application/json",
              Accept: "text/event-stream",
            },
            body: serializedPayload,
            redirect: "manual",
            signal: masterAbort.signal,
          }, round === 0);
        } catch (err) {
          clearTimeout(idleTimer);
          if (timedOutReason) {
            throw new NishAiError(
              "Nish AI timed out while responding. Please try again.",
              { code: "TIMEOUT", status: 504 }
            );
          }
          if (callerSignal?.aborted) throw err;
          logger?.warn("Nish AI network request failed", { code: err?.code || err?.name || "NETWORK_ERROR" });
          throw new NishAiError(
            "Could not reach Nish AI right now. Please try again in a moment.",
            { code: "NETWORK_ERROR" }
          );
        }

        if (!response.ok) {
          clearTimeout(idleTimer);
          const retryAfter = response.headers.get("retry-after") || "";
          await cancelBodyQuietly(response);
          const mapped = mapHttpErrorToSafeError(response.status, retryAfter);
          logger?.warn("Nish AI returned non-OK status", { status: response.status, code: mapped.code });
          throw mapped;
        }

        const contentType = String(response.headers.get("content-type") || "").toLowerCase();
        if (!contentType.includes("text/event-stream")) {
          clearTimeout(idleTimer);
          await cancelBodyQuietly(response);
          logger?.warn("Nish AI returned unexpected content-type", { status: response.status });
          throw new NishAiError(
            "Nish AI returned an unexpected response format (502). Please try again.",
            { code: "INVALID_CONTENT_TYPE", status: 502 }
          );
        }

        armTimer(idleTimeoutMs, "idle");

        let streamBytes = 0;
        let streamCompleted = false;
        let handoffEvent = null;
        let streamError = null;
        const pendingAsyncCallbacks = [];

        const enqueueCallback = (fn) => {
          if (pendingAsyncCallbacks.length >= 128) return;
          const p = (pendingAsyncCallbacks.at(-1) || Promise.resolve())
            .catch(() => {})
            .then(fn);
          pendingAsyncCallbacks.push(p);
        };

        try {
          await consumeSseStream(
            response.body,
            (event) => {
              armTimer(idleTimeoutMs, "idle");
              if (!event || typeof event !== "object") return;
              streamBytes += JSON.stringify(event).length;
              if (streamBytes > 4_000_000) throw new Error("Stream size limit exceeded");

              switch (event.type) {
                case "heartbeat":
                  // Keepalive only; timer already reset
                  break;

                case "reasoning":
                case "tool_result":
                case "title":
                case "provider_diagnostics":
                  // Explicitly do NOT expose hidden reasoning, raw tool args/results, or diagnostics to Telegram
                  break;

                case "pinned_files":
                  if(fileOutputRequested)enqueueCallback(async()=>{
                    if(!pinnedEventSeen){pinnedEventSeen=true;await onPinnedFiles?.();}
                    if(!Array.isArray(event.files)||event.files.length>12){await onArtifactDeliveryError?.();return;}
                    for(const rawFile of event.files){
                      masterAbort.signal.throwIfAborted();
                      try{
                        const file=normalizePinnedFile(rawFile);
                        if(downloadedPins.has(file.id))continue;
                        if(downloadedPins.size>=12||pinnedBytes+file.byteLength>3000000)throw new Error('Pin limit');
                        downloadedPins.add(file.id);pinnedBytes+=file.byteLength;
                        if(conflictingArtifactIds.has(file.id))throw new Error('Conflicting artifact ID');
                        const inline=inlineArtifacts.get(file.id);
                        let artifact;
                        if(inline){
                          if(inline.filename!==file.filename||inline.mediaType!==file.mimeType||inline.byteLength!==file.byteLength)throw new Error('Pin metadata mismatch');
                          artifact=inline.artifact;
                        }else{
                          validatePinnedFile(file,apiUrl);
                          artifact=await artifactReader(file,{apiUrl,apiToken,signal:masterAbort.signal});
                        }
                        await onArtifact?.(artifact,{pinned:true});
                      }catch{masterAbort.signal.throwIfAborted();await onArtifactDeliveryError?.();}
                    }
                  });
                  break;

                case "artifact":
                  if (event.artifact && typeof event.artifact.content === "string" &&
                      event.artifact.content.length <= 900_000) {
                    const artifact = event.artifact;
                    enqueueCallback(async()=>{
                      if(fileOutputRequested&&typeof artifact.id==='string'&&/^[-\w]{1,120}$/.test(artifact.id)){
                        try{
                          let bytes;
                          if(artifact.encoding==='base64'){
                            bytes=Buffer.from(artifact.content,'base64');
                            if(bytes.toString('base64')!==artifact.content){bytes.fill(0);throw new Error('Invalid base64');}
                          }else if(artifact.encoding===undefined)bytes=Buffer.from(artifact.content,'utf8');
                          else throw new Error('Unsupported encoding');
                          const byteLength=bytes.length;bytes.fill(0);
                          normalizePinnedFile({...artifact,byteLength});
                          if(artifact.size!==undefined&&artifact.size!==byteLength)throw new Error('Size mismatch');
                          const previous=inlineArtifacts.get(artifact.id);
                          if(previous&&JSON.stringify(previous.artifact)!==JSON.stringify(artifact))throw new Error('Conflicting artifact');
                          if(!previous){
                            if(inlineArtifacts.size>=64||inlineBytes+byteLength>3000000)throw new Error('Cache bound');
                            inlineArtifacts.set(artifact.id,{artifact,filename:artifact.filename,mediaType:artifact.mediaType,byteLength});inlineBytes+=byteLength;
                          }
                        }catch{conflictingArtifactIds.add(artifact.id);inlineArtifacts.delete(artifact.id);}
                      }
                      await onArtifact?.(artifact);
                    });
                  }
                  break;

                case "timeout":
                  streamError = new NishAiError("Nish AI timed out. Please try again.", { code: "TIMEOUT" });
                  break;

                case "checkpoint":
                  checkpointContent = fullContent;checkpointRawContent=rawContent;
                  break;

                case "reset": {
                  const scope = event.scope;
                  fullContent = scope === "request" ? requestStartContent : checkpointContent;
                  rawContent=scope === "request" ? "" : checkpointRawContent;
                  const resetSnapshot = fullContent;
                  enqueueCallback(async () => {
                    await onContent?.(resetSnapshot, { reset: true });
                  });
                  break;
                }

                case "content":
                case "delta": {
                  const delta = event.type === "content"
                    ? (typeof event.delta === "string" ? event.delta : "")
                    : (typeof event.text === "string" ? event.text : "");
                  if (!delta) break;
                  rawContent = `${rawContent}${delta}`.slice(0,64_000);
                  fullContent = stripResidualModelMarkup(rawContent);
                  const snapshot = fullContent;
                  enqueueCallback(async () => {
                    await onContent?.(snapshot, { reset: false });
                  });
                  break;
                }

                case "tool": {
                  const toolName = event.name;
                  const toolState = event.state;
                  const toolId = event.id;
                  enqueueCallback(async () => {
                    await recordToolEvent(toolId, toolName, toolState);
                  });
                  break;
                }

                case "handoff":
                  handoffEvent = event;
                  break;

                case "incomplete":
                  if (fullContent && !fullContent.endsWith("\n")) {
                    fullContent += "\n";
                  }
                  break;

                case "error":
                  streamError = new NishAiError(
                    "The reply service could not finish this response. Please retry shortly.",
                    // Remote codes are untrusted data, not local retry/cancellation policy.
                    { code: "STREAM_ERROR" }
                  );
                  break;

                case "done":
                  streamCompleted = true;
                  break;

                default:
                  break;
              }
            },
            {
              shouldStop: () => streamCompleted || Boolean(handoffEvent) || Boolean(streamError),
              onBatch: async () => {
                await Promise.all(pendingAsyncCallbacks);
                pendingAsyncCallbacks.length = 0;
              },
              onActivity: () => {armTimer(idleTimeoutMs, "idle");try{const activity=onActivity?.();activity?.catch?.(()=>{});}catch{/* Activity notification is not reply execution. */}},
              signal: masterAbort.signal,
            }
          );
        } catch (err) {
          clearTimeout(idleTimer);
          await Promise.allSettled(pendingAsyncCallbacks);
          if (timedOutReason) {
            throw new NishAiError(
              "Nish AI timed out while streaming the response. Please try again.",
              { code: "TIMEOUT", status: 504 }
            );
          }
          if (callerSignal?.aborted) throw err;
          throw new NishAiError(
            "The connection to Nish AI was interrupted. Please try again.",
            { code: "STREAM_INTERRUPTED" }
          );
        }

        clearTimeout(idleTimer);
        await Promise.allSettled(pendingAsyncCallbacks);

        if (streamError) {
          throw streamError;
        }

        if (handoffEvent && (!Array.isArray(handoffEvent.calls) || !Array.isArray(handoffEvent.continuation) || !handoffEvent.calls.length || handoffEvent.calls.length > 20)) {
          throw new NishAiError("Nish AI returned an invalid tool handoff. Please try again.", { code:"INVALID_HANDOFF" });
        }
        if (handoffEvent && Array.isArray(handoffEvent.calls) && Array.isArray(handoffEvent.continuation)) {
          if (round >= MAX_TOOL_CONTINUATIONS) {
            throw new NishAiError(
              "This turn reached its bounded tool budget. Send Continue to retry the latest unfinished request; no completion is claimed.",
              { code: "TOOL_LIMIT" }
            );
          }
          const results = await runToolCalls(handoffEvent.calls.slice(0,20),async call => {
            masterAbort.signal.throwIfAborted();
            await recordToolEvent(call.id||call.callId, call.name, "running");
            const name = sanitizeToolName(call.name);
            const valid = typeof call.callId === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(call.callId) &&
              call.args && typeof call.args === "object" && !Array.isArray(call.args);
            let result;
            if (!valid) throw new NishAiError("Nish AI returned an invalid tool call. Please try again.", { code:"INVALID_HANDOFF" });
            try {
            if ([...CLIENT_FILE_TOOLS,...LIVE_DATA_TOOLS,"search_web","run_virtual_cli","run_curl","load_database_file","search_database_files","pin_file","send_saved_file","recall_chat_memory","read_workspace_file","inspect_workspace_tree"].includes(name)) {
              result = CLIENT_FILE_TOOLS.includes(name)&&!fileOutputRequested?{ok:false,error:"No file requested"}:executeTool ? await executeTool({ name, args:call.args }) : { ok:false,error:"CLI disabled or unauthorized" };
            } else if(['fetch_url_markdown','deep_scrape'].includes(name)){
              try{
                if(Object.keys(call.args).some(k=>k!=='url')||typeof call.args.url!=='string')throw new Error();
                const content=await publicReader(call.args.url,{signal:masterAbort.signal});
                let bounded=content.slice(0,6000);while(JSON.stringify(bounded).length>6000)bounded=bounded.slice(0,-100);
                result={ok:true,content:bounded};
              }catch{result={ok:false,error:'Public page blocked, unavailable or over limits; use search_web if available or explain that browsing failed.'};}
            } else {
              result = await executeBrowserToolFallback(call);
              if(!result.ok)result.error='This browser-only tool is unavailable. Use search_web for web search, or answer without browsing; never claim a search succeeded.';
            }
            } catch {
              // A local adapter failure is tool evidence, not a broken chat stream.
              // Never replay: a consequential operation may already have executed.
              masterAbort.signal.throwIfAborted();
              result={ok:false,error:'Tool execution failed; completion is unconfirmed. Do not retry consequential operations automatically.'};
            }
            masterAbort.signal.throwIfAborted();
            if(!result||typeof result!=='object'||typeof result.ok!=='boolean'||(result.ok&&(typeof result.content!=='string'||!result.content.trim()))){
              result={ok:false,error:'Tool returned no usable completion evidence. Do not claim success or automatically repeat consequential operations.'};
            }
            const res = { id: String(call.callId || "invalid"), name, ok:result.ok === true,
              ...(result.ok ? { content: String(result.content || "Completed").slice(0,7000) } : { error:[...CLIENT_FILE_TOOLS,...LIVE_DATA_TOOLS,"search_web","run_virtual_cli","run_curl","load_database_file","search_database_files","pin_file","send_saved_file","recall_chat_memory","read_workspace_file","inspect_workspace_tree"].includes(name)?"Tool unavailable, blocked or failed; completion is unconfirmed. Do not repeat consequential operations automatically. For failed web lookup, try another supported read-only source or explain that live facts are unverified.":String(result.error || "Unsupported tool operation").slice(0,500) }) };
            await recordToolEvent(call.id||call.callId, call.name, res.ok ? "completed" : "failed");
            return res;
          },{signal:masterAbort.signal});
          continuation = handoffEvent.continuation;
          clientToolResults = results;
          continue;
        }

        if (!streamCompleted && !fullContent.trim()) {
          throw new NishAiError(
            "Nish AI ended the stream before completing a reply. Please try again.",
            { code: "INCOMPLETE_STREAM" }
          );
        }

        return {
          content: fullContent.trim(),
          tools: toolRecords.map(({ name, status, updatedAt }) => ({ name, status, updatedAt })),
        };
      }

      return {
        content: fullContent.trim(),
        tools: toolRecords.map(({ name, status, updatedAt }) => ({ name, status, updatedAt })),
      };
    } finally {
      inlineArtifacts.clear();conflictingArtifactIds.clear();
      clearTimeout(totalTimer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  }

  async function summarizeConversation({ previousSummary = "", messages = [], signal } = {}) {
    const cleanMessages = normalizeApiMessages(messages);
    if (cleanMessages.length < 2) return previousSummary;

    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => controller.abort(new Error("Summary timeout")), 25_000);

    try {
      const response = await fetchImpl(apiUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          action: "summarize",
          previousSummary: String(previousSummary || "").slice(0, MAX_SUMMARY_CHARS),
          messages: cleanMessages,
        }),
        redirect: "manual",
        signal: controller.signal,
      });

      if (!response.ok) {
        await cancelBodyQuietly(response);
        return null;
      }

      const data = await response.json().catch(() => null);
      if (data && typeof data.summary === "string") {
        return data.summary.trim().slice(0, MAX_SUMMARY_CHARS);
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  return {
    streamChat,
    summarizeConversation,
  };
}
