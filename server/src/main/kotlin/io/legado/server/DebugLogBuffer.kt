package io.legado.server

import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.io.PrintStream
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.ArrayDeque
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * 进程内有界环形日志缓冲（后端与前端严格分离），供 `/api/debug/logs/{backend|frontend}` 排查问题使用。
 *
 * - 写入前自动脱敏 Cookie / Authorization / Password / CSRF / Token / muid 等敏感字段；
 * - 后端通道通过幂等 tee `System.err` 捕获 `slf4j-simple`（Ktor 与各业务服务的全部日志）及堆栈输出，
 *   同时原样转发给原始 `System.err`，不改变容器/终端标准日志行为；
 * - 前端通道接收浏览器上报的 `error` / `warn` / 未捕获异常与 Promise 拒绝，避免污染后端日志流。
 */
class DebugLogBuffer(
    private val channel: String,
    val capacity: Int = DEFAULT_CAPACITY,
) {
    private val nextId = AtomicLong(1L)
    private val entries = ArrayDeque<DebugLogEntry>(capacity)

    fun append(
        level: String,
        message: String,
        source: String = channel,
        ts: Long = System.currentTimeMillis(),
        url: String? = null,
        stack: String? = null,
    ): DebugLogEntry {
        val cleanLevel = normalizeLevel(level)
        val cleanMessage = redactSensitive(message).take(MAX_MESSAGE_CHARS)
        val cleanUrl = url?.let { redactSensitive(it).take(MAX_URL_CHARS) }?.takeIf { it.isNotBlank() }
        val cleanStack = stack?.let { redactSensitive(it).take(MAX_STACK_CHARS) }?.takeIf { it.isNotBlank() }
        val entry = DebugLogEntry(
            id = nextId.getAndIncrement(),
            ts = ts,
            level = cleanLevel,
            source = source.take(64),
            message = cleanMessage,
            url = cleanUrl,
            stack = cleanStack,
        )
        synchronized(entries) {
            if (entries.size >= capacity) entries.removeFirst()
            entries.addLast(entry)
        }
        return entry
    }

    fun query(
        limit: Int = 200,
        sinceId: Long = 0L,
        level: String? = null,
        queryText: String? = null,
    ): DebugLogResponse {
        val cappedLimit = limit.coerceIn(1, capacity)
        val levelFilter = level?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val needle = queryText?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val snapshot: List<DebugLogEntry>
        synchronized(entries) {
            snapshot = entries.filter { entry ->
                if (sinceId > 0L && entry.id <= sinceId) return@filter false
                if (levelFilter != null && !entry.level.equals(levelFilter, ignoreCase = true)) return@filter false
                if (needle != null) {
                    val haystack = "${entry.source} ${entry.message} ${entry.url.orEmpty()} ${entry.stack.orEmpty()}".lowercase()
                    if (!haystack.contains(needle)) return@filter false
                }
                true
            }
        }
        val selected = if (sinceId > 0L) {
            snapshot.take(cappedLimit)
        } else {
            snapshot.takeLast(cappedLimit)
        }
        return DebugLogResponse(
            channel = channel,
            capacity = capacity,
            count = selected.size,
            nextId = (selected.lastOrNull()?.id ?: sinceId),
            entries = selected,
        )
    }

    fun clear() {
        synchronized(entries) {
            entries.clear()
        }
    }

    companion object {
        const val DEFAULT_CAPACITY = 1000
        const val MAX_BATCH_SIZE = 100
        private const val MAX_MESSAGE_CHARS = 4096
        private const val MAX_URL_CHARS = 512
        private const val MAX_STACK_CHARS = 8192

        private val LINE_TIME_FORMAT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS")
            .withZone(ZoneId.systemDefault())

        private val SLF4J_LEVEL_PATTERN = Regex("""\b(TRACE|DEBUG|INFO|WARN|ERROR)\b""")

        private val REDACTION_RULES: List<Pair<Regex, String>> = listOf(
            Regex("""(?i)(authorization|proxy-authorization|cookie|set-cookie)\s*:\s*[^\r\n]+""") to "$1: [REDACTED]",
            Regex("""(?i)"(password|currentPassword|newPassword|csrf|csrfToken|token|cookie|muid|secret)"\s*:\s*"[^"]*"""") to """"$1":"[REDACTED]"""",
            Regex("""(?i)\b(password|csrf|csrfToken|token|muid|sec-ms-gec|session|sid)=([^&\s;"']+)""") to "$1=[REDACTED]",
        )

        fun redactSensitive(raw: String): String {
            var result = raw
            for ((regex, replacement) in REDACTION_RULES) {
                result = regex.replace(result, replacement)
            }
            return result
        }

        private fun normalizeLevel(raw: String): String = when (raw.trim().lowercase()) {
            "trace", "debug", "info", "warn", "warning", "error" -> if (raw.equals("warning", ignoreCase = true)) "warn" else raw.trim().lowercase()
            else -> "info"
        }

        fun detectLevelFromLine(line: String): String =
            SLF4J_LEVEL_PATTERN.find(line)?.groupValues?.get(1)?.lowercase() ?: "info"

        fun formatText(response: DebugLogResponse): String =
            response.entries.joinToString("\n") { entry ->
                val tsText = LINE_TIME_FORMAT.format(Instant.ofEpochMilli(entry.ts))
                val base = "[$tsText] #${entry.id} [${entry.level.uppercase()}] [${entry.source}] ${entry.message}"
                buildString {
                    append(base)
                    entry.url?.let { append(" (url=").append(it).append(')') }
                    entry.stack?.let { append('\n').append(it) }
                }
            }
    }
}

object DebugLogs {
    const val SETTING_KEY = "debug_logs_enabled"

    @Volatile
    var enabled: Boolean = false

    val backend = DebugLogBuffer("backend")
    val frontend = DebugLogBuffer("frontend")
    private val teeInstalled = AtomicBoolean(false)

    /** 按数据库配置与环境变量 `LEGADO_DEBUG_LOGS` 初始化开关（默认关闭）。 */
    fun loadEnabled(database: Database) {
        val stored = database.getSetting(SETTING_KEY)?.trim()?.lowercase()
        enabled = when (stored) {
            "true", "1" -> true
            "false", "0" -> false
            else -> System.getenv("LEGADO_DEBUG_LOGS")?.trim()?.equals("true", ignoreCase = true) == true
        }
    }

    /** 幂等包裹 `System.err`，在不影响原有控制台输出的前提下把全部后端日志写入内存环形缓冲。 */
    fun installBackendStderrTee() {
        if (!teeInstalled.compareAndSet(false, true)) return
        val original = System.err
        val teeStream = PrintStream(TeeLineOutputStream(original) { line ->
            if (enabled && line.isNotBlank()) {
                backend.append(
                    level = DebugLogBuffer.detectLevelFromLine(line),
                    message = line,
                    source = "stderr",
                )
            }
        }, true, StandardCharsets.UTF_8)
        System.setErr(teeStream)
    }

    private class TeeLineOutputStream(
        private val target: OutputStream,
        private val onLine: (String) -> Unit,
    ) : OutputStream() {
        private val lineBuffer = ByteArrayOutputStream(256)
        private val inCallback = ThreadLocal.withInitial { false }

        @Synchronized
        override fun write(b: Int) {
            target.write(b)
            collectByte(b)
        }

        @Synchronized
        override fun write(b: ByteArray, off: Int, len: Int) {
            target.write(b, off, len)
            for (i in off until off + len) {
                collectByte(b[i].toInt() and 0xFF)
            }
        }

        override fun flush() {
            target.flush()
        }

        private fun collectByte(byteVal: Int) {
            if (inCallback.get()) return
            if (byteVal == '\n'.code) {
                emitLine()
            } else if (byteVal != '\r'.code && lineBuffer.size() < 16_384) {
                lineBuffer.write(byteVal)
            }
        }

        private fun emitLine() {
            if (lineBuffer.size() == 0) return
            val line = lineBuffer.toString(StandardCharsets.UTF_8)
            lineBuffer.reset()
            inCallback.set(true)
            try {
                onLine(line)
            } finally {
                inCallback.set(false)
            }
        }
    }
}
