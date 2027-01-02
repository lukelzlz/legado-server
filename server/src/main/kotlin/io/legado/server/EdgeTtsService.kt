package io.legado.server

import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.WebSocket
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.Duration
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class EdgeTtsService(
    private val client: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(10))
        .followRedirects(HttpClient.Redirect.NORMAL)
        .build()
) {
    private val cache = ConcurrentHashMap<String, ByteArray>()
    private val maxCacheSize = 250

    companion object {
        private const val TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4"
        private const val WSS_BASE_URL = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1"
        private const val CHROMIUM_FULL_VERSION = "143.0.3650.75"
        private const val CHROMIUM_MAJOR_VERSION = "143"
        private const val USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$CHROMIUM_MAJOR_VERSION.0.0.0 Safari/537.36 Edg/$CHROMIUM_MAJOR_VERSION.0.0.0"
        private const val ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold"
        private const val WIN_EPOCH = 11644473600L
        private const val SEC_MS_GEC_VERSION = "2-$CHROMIUM_FULL_VERSION"

        val DEFAULT_VOICES = listOf(
            TtsVoice("zh-CN-XiaoxiaoNeural", "晓晓 (女声·温暖自然·推荐)", "zh-CN", "Female", "中文普通话", "edge", "适合小说叙述与日常对话"),
            TtsVoice("zh-CN-YunxiNeural", "云希 (男声·沉稳磁性·推荐)", "zh-CN", "Male", "中文普通话", "edge", "适合玄幻、都市小说旁白与对话"),
            TtsVoice("zh-CN-YunjianNeural", "云健 (男声·激情影视解说)", "zh-CN", "Male", "中文普通话", "edge", "影视解说、热血玄幻音色"),
            TtsVoice("zh-CN-XiaoyiNeural", "晓伊 (女声·柔和抒情)", "zh-CN", "Female", "中文普通话", "edge", "抒情、言情、文艺小说"),
            TtsVoice("zh-CN-YunyangNeural", "云扬 (男声·专业新闻播报)", "zh-CN", "Male", "中文普通话", "edge", "专业稳重播音员音色"),
            TtsVoice("zh-CN-liaoning-XiaobeiNeural", "晓北 (东北话·风趣女声)", "zh-CN-liaoning", "Female", "东北话", "edge", "风趣幽默的东北口音"),
            TtsVoice("zh-CN-shaanxi-XiaoniNeural", "晓妮 (陕西话·特色女声)", "zh-CN-shaanxi", "Female", "陕西话", "edge", "地道西北陕西口音"),
            TtsVoice("zh-TW-HsiaoChenNeural", "晓臻 (台湾腔·温柔女声)", "zh-TW", "Female", "台湾国语", "edge", "台湾国语自然女声"),
            TtsVoice("zh-TW-YunJheNeural", "云哲 (台湾腔·清澈男声)", "zh-TW", "Male", "台湾国语", "edge", "台湾国语阳光男声"),
            TtsVoice("zh-HK-HiuMaanNeural", "晓曼 (粤语·自然女声)", "zh-HK", "Female", "粤语", "edge", "标准粤语自然女声"),
            TtsVoice("zh-HK-WanLungNeural", "云龙 (粤语·磁性男声)", "zh-HK", "Male", "粤语", "edge", "标准粤语磁性男声"),
            TtsVoice("en-US-JennyNeural", "Jenny (英文·自然女声)", "en-US", "Female", "English (US)", "edge", "Natural American English Female"),
            TtsVoice("en-US-GuyNeural", "Guy (英文·自然男声)", "en-US", "Male", "English (US)", "edge", "Natural American English Male"),
        )

        private val SHA256_INITIAL = intArrayOf(
            0x6A09E667, 0xBB67AE85.toInt(), 0x3C6EF372, 0xA54FF53A.toInt(),
            0x510E527F, 0x9B05688C.toInt(), 0x1F83D9AB, 0x5BE0CD19,
        )
        private val SHA256_STATE = intArrayOf(
            0xFD9FBEA2.toInt(), 0x91243CE7.toInt(), 0xBE499094.toInt(), 0xCD2E1E0A.toInt(),
            0x6C006F49, 0x04BD35AB, 0xFEB0A7E4.toInt(), 0x03EFFBD2,
        )
        private val SHA256_SCHEDULE = intArrayOf(
            0xEB24BF9E.toInt(), 0x1558691F, 0xA0C09EE2.toInt(), 0x0CFA32BA,
            0xA622EE8C.toInt(), 0xD1DD9491.toInt(), 0xC0DD25A0.toInt(), 0xF9E70AB6.toInt(),
            0xF0C31573.toInt(), 0x7058CE4E, 0x7188E606, 0x00E5AB33,
            0xD258B060.toInt(), 0x72766564,
        )
        private val SHA256_ROUND_CONSTANTS = intArrayOf(
            0x428A2F98, 0x71374491, 0xB5C0FBCF.toInt(), 0xE9B5DBA5.toInt(),
            0x3956C25B, 0x59F111F1, 0x923F82A4.toInt(), 0xAB1C5ED5.toInt(),
            0xD807AA98.toInt(), 0x12835B01, 0x243185BE, 0x550C7DC3,
            0x72BE5D74, 0x80DEB1FE.toInt(), 0x9BDC06A7.toInt(), 0xC19BF174.toInt(),
            0xE49B69C1.toInt(), 0xEFBE4786.toInt(), 0x0FC19DC6, 0x240CA1CC,
            0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
            0x983E5152.toInt(), 0xA831C66D.toInt(), 0xB00327C8.toInt(), 0xBF597FC7.toInt(),
            0xC6E00BF3.toInt(), 0xD5A79147.toInt(), 0x06CA6351, 0x14292967,
            0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13,
            0x650A7354, 0x766A0ABB, 0x81C2C92E.toInt(), 0x92722C85.toInt(),
            0xA2BFE8A1.toInt(), 0xA81A664B.toInt(), 0xC24B8B70.toInt(), 0xC76C51A3.toInt(),
            0xD192E819.toInt(), 0xD6990624.toInt(), 0xF40E3585.toInt(), 0x106AA070,
            0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5,
            0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
            0x748F82EE, 0x78A5636F, 0x84C87814.toInt(), 0x8CC70208.toInt(),
            0x90BEFFFA.toInt(), 0xA4506CEB.toInt(), 0xBEF9A3F7.toInt(), 0xC67178F2.toInt(),
        )
        private const val SHA256_ADJUSTMENT = 0xC9DC06A7.toInt()
        private val SHA256_BLOCK_CONSTANTS = SHA256_ROUND_CONSTANTS.clone().also { it[14] = SHA256_ADJUSTMENT }
        private const val SHA256_SIGMA0_ADJUSTMENT = 0x059C0B80
        private const val SHA256_SIGMA1_ADJUSTMENT = 0x000B92C0
        private val CS64_COEFFICIENTS = arrayOf(
            intArrayOf(0xE82E91B1.toInt(), 0xB32700D0.toInt()),
            intArrayOf(0x44DE24C6, 0x88DFF51D.toInt()),
            intArrayOf(0x3BEB65BC, 0x29514038),
            intArrayOf(0xC89C5933.toInt(), 0xB328CBDF.toInt()),
            intArrayOf(0x8D1EC211.toInt(), 0xD405B4D5.toInt()),
            intArrayOf(0x314EF5D5, 0x26E55F3C),
            intArrayOf(0xE92491B1.toInt(), 0x607801C6),
            intArrayOf(0xF0A5B9D5.toInt(), 0x82B2C1FB.toInt()),
            intArrayOf(0x06064CF3, 0xFA51A3DA.toInt()),
            intArrayOf(0xDA79FA60.toInt(), 0x207CC464),
            intArrayOf(0xBED20560.toInt(), 0x3C3C74F3),
            intArrayOf(0x89F9C9F8.toInt(), 0xD2D14B61.toInt()),
            intArrayOf(0x35FA38C6, 0xBB04A2C1.toInt()),
            intArrayOf(0xCB49E3C6.toInt(), 0xC5626167.toInt()),
        )
        private const val CS64_FACTOR = 0x82893933.toInt()
        private const val CS64_ADJUSTMENT0 = 0xF2F90B1A.toInt()
        private const val CS64_ADJUSTMENT1 = 0x0B1A0000

        private fun sigma0(v: Int): Int = v.rotateRight(7) xor v.rotateRight(18) xor (v ushr 3)
        private fun sigma1(v: Int): Int = v.rotateRight(17) xor v.rotateRight(19) xor (v ushr 10)
        private fun bigSigma0(v: Int): Int = v.rotateRight(2) xor v.rotateRight(13) xor v.rotateRight(22)
        private fun bigSigma1(v: Int): Int = v.rotateRight(6) xor v.rotateRight(11) xor v.rotateRight(25)

        private fun sha256Rounds(state: IntArray, words: IntArray, firstRound: Int = 0): IntArray {
            var a = state[0]; var b = state[1]; var c = state[2]; var d = state[3]
            var e = state[4]; var f = state[5]; var g = state[6]; var h = state[7]
            val constants = if (firstRound == 14) SHA256_BLOCK_CONSTANTS else SHA256_ROUND_CONSTANTS
            for (i in firstRound until 64) {
                val t1 = h + bigSigma1(e) + (g xor (e and (f xor g))) + constants[i] + words[i]
                val t2 = bigSigma0(a) + ((a and b) or (c and (a or b)))
                h = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2
            }
            return intArrayOf(a, b, c, d, e, f, g, h)
        }

        private fun expandSchedule(words: IntArray, firstWord: Int = 16) {
            for (i in firstWord until 64) {
                words[i] = sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]
            }
        }

        private fun sha256Init(data: ByteArray): IntArray {
            val words = IntArray(64)
            words[14] = ((data[0].toInt() and 0xFF) shl 16) or ((data[1].toInt() and 0xFF) shl 8) or (data[2].toInt() and 0xFF)
            words[15] = ((data[3].toInt() and 0xFF) shl 24) or ((data[4].toInt() and 0xFF) shl 16) or
                ((data[5].toInt() and 0xFF) shl 8) or (data[6].toInt() and 0xFF)
            for (i in 16 until 30) {
                var v = SHA256_SCHEDULE[i - 16]
                if (i - 2 >= 14) {
                    v += if (i == 16) (sigma1(words[i - 2]) xor SHA256_SIGMA1_ADJUSTMENT) else sigma1(words[i - 2])
                }
                if (i - 7 >= 14) v += words[i - 7]
                if (i - 15 >= 14) {
                    v += if (i == 29) (sigma0(words[i - 15]) xor SHA256_SIGMA0_ADJUSTMENT) else sigma0(words[i - 15])
                }
                words[i] = v
            }
            words[30] = sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] +
                SHA256_ADJUSTMENT - SHA256_ROUND_CONSTANTS[14]
            expandSchedule(words, 31)
            val working = sha256Rounds(SHA256_STATE, words, 14)
            return IntArray(8) { SHA256_INITIAL[it] + working[it] }
        }

        private fun gecSha256Digest(data: ByteArray): ByteArray {
            require(data.size >= 7) { "Token salt must contain at least seven bytes" }
            val length = 57 + data.size
            val tail = data.copyOfRange(7, data.size)
            val zeros = ((55 - length) % 64 + 64) % 64
            val padded = ByteArray(tail.size + 1 + zeros + 8)
            System.arraycopy(tail, 0, padded, 0, tail.size)
            padded[tail.size] = 0x80.toByte()
            val bitLen = length.toLong() * 8L
            for (i in 0 until 8) {
                padded[padded.size - 1 - i] = ((bitLen ushr (i * 8)) and 0xFFL).toByte()
            }
            var state = sha256Init(data.copyOfRange(0, 7))
            val words = IntArray(64)
            for (offset in padded.indices step 64) {
                for (i in 0 until 16) {
                    val j = offset + i * 4
                    words[i] = ((padded[j].toInt() and 0xFF) shl 24) or
                        ((padded[j + 1].toInt() and 0xFF) shl 16) or
                        ((padded[j + 2].toInt() and 0xFF) shl 8) or
                        (padded[j + 3].toInt() and 0xFF)
                }
                expandSchedule(words, 16)
                val working = sha256Rounds(state, words, 0)
                state = IntArray(8) { state[it] + working[it] }
            }
            val out = ByteArray(32)
            for (i in 0 until 8) {
                val v = state[i]
                out[i * 4] = (v ushr 24).toByte()
                out[i * 4 + 1] = (v ushr 16).toByte()
                out[i * 4 + 2] = (v ushr 8).toByte()
                out[i * 4 + 3] = v.toByte()
            }
            return out
        }

        private fun readU32Le(bytes: ByteArray, offset: Int): Int =
            (bytes[offset].toInt() and 0xFF) or
                ((bytes[offset + 1].toInt() and 0xFF) shl 8) or
                ((bytes[offset + 2].toInt() and 0xFF) shl 16) or
                ((bytes[offset + 3].toInt() and 0xFF) shl 24)

        private fun cs64Digest(data: ByteArray, digest: ByteArray): Pair<Int, Int> {
            val keyA = readU32Le(digest, 0) or 1
            val keyB = readU32Le(digest, 4) or 1
            val factorA = keyA * CS64_FACTOR
            val factorB = keyB * CS64_FACTOR
            val input = ByteArray(1 + data.size)
            System.arraycopy(data, 0, input, 1, data.size)
            val padRem = (-input.size % 4 + 4) % 4
            val padded = input.copyOf(input.size + padRem)
            var wordCount = padded.size / 4
            if (wordCount % 2 != 0) wordCount += 1
            val total = CS64_COEFFICIENTS.size + wordCount
            val terms = IntArray(total)
            val offsets = IntArray(total)
            for (i in CS64_COEFFICIENTS.indices) {
                terms[i] = CS64_COEFFICIENTS[i][0] * (if (i % 2 == 0) factorA else factorB)
                offsets[i] = CS64_COEFFICIENTS[i][1]
            }
            for (i in 0 until wordCount) {
                val w = if (i * 4 + 4 <= padded.size) readU32Le(padded, i * 4) else 0
                var term = w * (if (i % 2 == 0) keyA else keyB)
                var offset = w.rotateLeft(16) * (if (i % 2 == 0) 0xEF0569FB.toInt() else 0xC31713DB.toInt())
                if (i == 0) {
                    term += CS64_ADJUSTMENT0 * factorA
                    offset += CS64_ADJUSTMENT1
                }
                terms[CS64_COEFFICIENTS.size + i] = term
                offsets[CS64_COEFFICIENTS.size + i] = offset
            }
            var swapAcc = 0
            var swapLast = 0
            var state = 0
            var acc = 0
            for (i in 0 until total step 2) {
                val x = terms[i]
                val y = terms[i + 1]
                var t = (offsets[i] + x).rotateLeft(16)
                var q = t * 0x76F50F34
                swapAcc += q.rotateLeft(16) * 0xC3EFEA97.toInt() + q
                t = (offsets[i + 1] + y).rotateLeft(16)
                q = t * 0x1881CE3C
                swapLast = q.rotateLeft(16) * 0x35BD1EC9 + q
                swapAcc += swapLast

                state = state * keyA + x
                state = state.rotateLeft(16) * 0xCF98B111.toInt()
                state = state.rotateLeft(16) * 0x87085B9F.toInt()
                state = state.rotateLeft(16) * 0x12CEB96D
                state = state.rotateLeft(16) * 0x257E1D83
                acc += state
                t = state * keyB + y
                t = t.rotateLeft(16) * 0xA27416F5.toInt()
                t = t.rotateLeft(16) * 0xD38396FF.toInt()
                state = (t.rotateLeft(16) * 0x7C932B89).rotateLeft(16) * 0xBFA49F69.toInt()
                acc += state
            }
            return (swapLast xor state) to (swapAcc xor acc)
        }

        private fun formatU32LeHex(v: Int): String =
            "%02X%02X%02X%02X".format(v and 0xFF, (v ushr 8) and 0xFF, (v ushr 16) and 0xFF, (v ushr 24) and 0xFF)

        fun generateSecMsGec(unixSeconds: Long = System.currentTimeMillis() / 1000L): String {
            var ticks = unixSeconds + WIN_EPOCH
            ticks -= (ticks % 300L)
            val fileTimeTicks = ticks * 10000000L
            val data = "$fileTimeTicks$TRUSTED_CLIENT_TOKEN".toByteArray(StandardCharsets.US_ASCII)
            val digest = gecSha256Digest(data)
            val (c0, c1) = cs64Digest(data, digest)
            val cs64Hex = formatU32LeHex(c0) + formatU32LeHex(c1)
            val shaHex = digest.joinToString("") { b -> "%02X".format(b) }
            return "$cs64Hex-$shaHex"
        }

        fun generateMuid(): String {
            val bytes = ByteArray(16)
            java.util.concurrent.ThreadLocalRandom.current().nextBytes(bytes)
            return bytes.joinToString("") { b -> "%02X".format(b) }
        }
    }

    fun listVoices(): List<TtsVoice> = DEFAULT_VOICES

    fun synthesize(
        text: String,
        voice: String = "zh-CN-XiaoxiaoNeural",
        rate: Int = 0,
        pitch: Int = 0,
        timeoutSeconds: Long = 15,
    ): ByteArray {
        val cleanText = text.trim()
        if (cleanText.isEmpty()) return ByteArray(0)

        // Guard: skip synthesis for punctuation-only or trivially short text (e.g. a bare `"` quote)
        // which would cause Edge-TTS to return 0 bytes, leading to ERR_REQUEST_RANGE_NOT_SATISFIABLE.
        val strippedForCheck = cleanText.replace(Regex("[\\s\\p{Punct}\\u2000-\\u206F\\u2018\\u2019\\u201C\\u201D\\u3000-\\u303F\\uFF00-\\uFFEF]"), "")
        if (strippedForCheck.length < 2) return ByteArray(0)

        val cacheKey = "$voice:$rate:$pitch:$cleanText"
        cache[cacheKey]?.let { return it }

        val rateStr = if (rate >= 0) "+$rate%" else "$rate%"
        val pitchStr = if (pitch >= 0) "+${pitch}Hz" else "${pitch}Hz"
        val requestId = UUID.randomUUID().toString().replace("-", "")

        val escapedText = xmlEscape(cleanText)
        val ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>" +
                "<voice name='$voice'>" +
                "<prosody pitch='$pitchStr' rate='$rateStr' volume='+0%'>$escapedText</prosody>" +
                "</voice></speak>"

        val audioBuffer = ByteArrayOutputStream()
        val future = CompletableFuture<ByteArray>()

        val listener = object : WebSocket.Listener {
            override fun onText(webSocket: WebSocket, data: CharSequence, last: Boolean): CompletionStage<*>? {
                val str = data.toString()
                if (str.contains("Path:turn.end")) {
                    future.complete(audioBuffer.toByteArray())
                    webSocket.sendClose(WebSocket.NORMAL_CLOSURE, "Done")
                }
                return super.onText(webSocket, data, last)
            }

            override fun onBinary(webSocket: WebSocket, data: ByteBuffer, last: Boolean): CompletionStage<*>? {
                if (data.remaining() > 2) {
                    val headerLen = data.short.toInt() and 0xFFFF
                    if (data.remaining() >= headerLen) {
                        val headerBytes = ByteArray(headerLen)
                        data.get(headerBytes)
                        val audioBytes = ByteArray(data.remaining())
                        data.get(audioBytes)
                        if (audioBytes.isNotEmpty()) {
                            synchronized(audioBuffer) {
                                audioBuffer.write(audioBytes)
                            }
                        }
                    }
                }
                return super.onBinary(webSocket, data, last)
            }

            override fun onError(webSocket: WebSocket, error: Throwable) {
                if (!future.isDone) {
                    future.completeExceptionally(error)
                }
            }

            override fun onClose(webSocket: WebSocket, statusCode: Int, reason: String): CompletionStage<*>? {
                if (!future.isDone) {
                    future.complete(audioBuffer.toByteArray())
                }
                return super.onClose(webSocket, statusCode, reason)
            }
        }

        val connectionId = UUID.randomUUID().toString().replace("-", "")
        val secMsGec = generateSecMsGec()
        val muid = generateMuid()
        val wssUrl = "$WSS_BASE_URL?TrustedClientToken=$TRUSTED_CLIENT_TOKEN&Sec-MS-GEC=$secMsGec&Sec-MS-GEC-Version=$SEC_MS_GEC_VERSION&ConnectionId=$connectionId"

        val ws = client.newWebSocketBuilder()
            .header("User-Agent", USER_AGENT)
            .header("Origin", ORIGIN)
            .header("Pragma", "no-cache")
            .header("Cache-Control", "no-cache")
            .header("Accept-Encoding", "gzip, deflate, br, zstd")
            .header("Accept-Language", "en-US,en;q=0.9")
            .header("Cookie", "muid=$muid;")
            .buildAsync(URI.create(wssUrl), listener)
            .get(timeoutSeconds, TimeUnit.SECONDS)

        try {
            val configMsg = "Content-Type:application/json; charset=utf-8\r\n" +
                    "Path:speech.config\r\n\r\n" +
                    "{\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}"

            ws.sendText(configMsg, true)

            val ssmlMsg = "X-RequestId:$requestId\r\n" +
                    "Content-Type:application/ssml+xml\r\n" +
                    "Path:ssml\r\n\r\n" +
                    ssml

            ws.sendText(ssmlMsg, true)

            val result = future.get(timeoutSeconds, TimeUnit.SECONDS)
            if (result.isNotEmpty()) {
                if (cache.size > maxCacheSize) {
                    cache.clear()
                }
                cache[cacheKey] = result
            }
            return result
        } catch (e: Exception) {
            ws.abort()
            throw e
        }
    }

    /**
     * Sends MP3 frames to the callback as they arrive from Edge-TTS while also
     * retaining the existing bounded in-memory cache for completed chunks.
     */
    fun synthesizeStream(
        text: String,
        voice: String = "zh-CN-XiaoxiaoNeural",
        rate: Int = 0,
        pitch: Int = 0,
        timeoutSeconds: Long = 15,
        onAudio: (ByteArray) -> Unit,
    ) {
        val cleanText = text.trim()
        if (cleanText.isEmpty()) return

        val strippedForCheck = cleanText.replace(Regex("[\\s\\p{Punct}\\u2000-\\u206F\\u2018\\u2019\\u201C\\u201D\\u3000-\\u303F\\uFF00-\\uFFEF]"), "")
        if (strippedForCheck.length < 2) return

        val cacheKey = "$voice:$rate:$pitch:$cleanText"
        cache[cacheKey]?.let { cached ->
            onAudio(cached)
            return
        }

        val rateStr = if (rate >= 0) "+$rate%" else "$rate%"
        val pitchStr = if (pitch >= 0) "+${pitch}Hz" else "${pitch}Hz"
        val requestId = UUID.randomUUID().toString().replace("-", "")
        val escapedText = xmlEscape(cleanText)
        val ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>" +
                "<voice name='$voice'>" +
                "<prosody pitch='$pitchStr' rate='$rateStr' volume='+0%'>$escapedText</prosody>" +
                "</voice></speak>"
        var attempt = 0
        while (attempt < 2) {
            attempt++
            val audioBuffer = ByteArrayOutputStream()
            val future = CompletableFuture<Unit>()

            val listener = object : WebSocket.Listener {
                override fun onText(webSocket: WebSocket, data: CharSequence, last: Boolean): CompletionStage<*>? {
                    if (data.toString().contains("Path:turn.end")) {
                        future.complete(Unit)
                        webSocket.sendClose(WebSocket.NORMAL_CLOSURE, "Done")
                    }
                    return super.onText(webSocket, data, last)
                }

                override fun onBinary(webSocket: WebSocket, data: ByteBuffer, last: Boolean): CompletionStage<*>? {
                    if (data.remaining() > 2) {
                        val headerLen = data.short.toInt() and 0xFFFF
                        if (data.remaining() >= headerLen) {
                            val headerBytes = ByteArray(headerLen)
                            data.get(headerBytes)
                            val audioBytes = ByteArray(data.remaining())
                            data.get(audioBytes)
                            if (audioBytes.isNotEmpty()) {
                                synchronized(audioBuffer) { audioBuffer.write(audioBytes) }
                                onAudio(audioBytes)
                            }
                        }
                    }
                    return super.onBinary(webSocket, data, last)
                }

                override fun onError(webSocket: WebSocket, error: Throwable) {
                    future.completeExceptionally(error)
                }

                override fun onClose(webSocket: WebSocket, statusCode: Int, reason: String): CompletionStage<*>? {
                    if (!future.isDone) future.complete(Unit)
                    return super.onClose(webSocket, statusCode, reason)
                }
            }

            val connectionId = UUID.randomUUID().toString().replace("-", "")
            val secMsGec = generateSecMsGec()
            val muid = generateMuid()
            val wssUrl = "$WSS_BASE_URL?TrustedClientToken=$TRUSTED_CLIENT_TOKEN&Sec-MS-GEC=$secMsGec&Sec-MS-GEC-Version=$SEC_MS_GEC_VERSION&ConnectionId=$connectionId"
            var ws: WebSocket? = null

            try {
                ws = client.newWebSocketBuilder()
                    .header("User-Agent", USER_AGENT)
                    .header("Origin", ORIGIN)
                    .header("Pragma", "no-cache")
                    .header("Cache-Control", "no-cache")
                    .header("Accept-Encoding", "gzip, deflate, br, zstd")
                    .header("Accept-Language", "en-US,en;q=0.9")
                    .header("Cookie", "muid=$muid;")
                    .buildAsync(URI.create(wssUrl), listener)
                    .get(timeoutSeconds, TimeUnit.SECONDS)

                val configMsg = "Content-Type:application/json; charset=utf-8\r\n" +
                        "Path:speech.config\r\n\r\n" +
                        "{\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}"
                ws.sendText(configMsg, true)
                val ssmlMsg = "X-RequestId:$requestId\r\n" +
                        "Content-Type:application/ssml+xml\r\n" +
                        "Path:ssml\r\n\r\n" +
                        ssml
                ws.sendText(ssmlMsg, true)
                future.get(timeoutSeconds, TimeUnit.SECONDS)
                val result = audioBuffer.toByteArray()
                if (result.isNotEmpty()) {
                    if (cache.size > maxCacheSize) cache.clear()
                    cache[cacheKey] = result
                }
                return
            } catch (e: Exception) {
                ws?.abort()
                if (attempt < 2 && audioBuffer.size() == 0) {
                    Thread.sleep(150)
                    continue
                }
                throw e
            }
        }
    }

    fun synthesizeCustom(request: TtsSpeakRequest, timeoutSeconds: Long = 15): Pair<String, ByteArray> {
        val targetUrl = request.customUrl ?: throw IllegalArgumentException("customUrl is required for custom TTS")
        val cleanText = request.text.trim()
        val voice = request.voice
        val speedMultiplier = (1.0 + request.rate / 100.0).coerceIn(0.2, 4.0)

        var resolvedUrl = targetUrl
            .replace("{{speakText}}", URLEncoder.encode(cleanText, StandardCharsets.UTF_8))
            .replace("{{speakVoice}}", URLEncoder.encode(voice, StandardCharsets.UTF_8))
            .replace("{{speakSpeed}}", speedMultiplier.toString())

        val method = request.customMethod?.uppercase() ?: "GET"
        val reqBuilder = HttpRequest.newBuilder().timeout(Duration.ofSeconds(timeoutSeconds))

        request.customHeader?.let { headerRaw ->
            runCatching {
                val json = Json.parseToJsonElement(headerRaw).jsonObject
                for ((k, v) in json) {
                    reqBuilder.header(k, v.jsonPrimitive.content)
                }
            }
        }

        if (method == "POST") {
            val bodyTemplate = request.customBody ?: ""
            val resolvedBody = bodyTemplate
                .replace("{{speakText}}", cleanText)
                .replace("{{speakVoice}}", voice)
                .replace("{{speakSpeed}}", speedMultiplier.toString())
            reqBuilder.uri(URI.create(resolvedUrl))
            reqBuilder.POST(HttpRequest.BodyPublishers.ofString(resolvedBody, StandardCharsets.UTF_8))
        } else {
            reqBuilder.uri(URI.create(resolvedUrl))
            reqBuilder.GET()
        }

        val response = client.send(reqBuilder.build(), HttpResponse.BodyHandlers.ofByteArray())
        val contentType = response.headers().firstValue("Content-Type").orElse("audio/mpeg")
        return Pair(contentType, response.body())
    }

    fun synthesizeCustomStream(
        request: TtsSessionChunkRequest,
        timeoutSeconds: Long = 15,
        onAudio: (ByteArray) -> Unit,
    ): String {
        val targetUrl = request.customUrl ?: throw IllegalArgumentException("customUrl is required for custom TTS")
        val cleanText = request.text.trim()
        val speedMultiplier = (1.0 + request.rate / 100.0).coerceIn(0.2, 4.0)
        val resolvedUrl = targetUrl
            .replace("{{speakText}}", URLEncoder.encode(cleanText, StandardCharsets.UTF_8))
            .replace("{{speakVoice}}", URLEncoder.encode(request.voice, StandardCharsets.UTF_8))
            .replace("{{speakSpeed}}", speedMultiplier.toString())
        val method = request.customMethod?.uppercase() ?: "GET"
        val reqBuilder = HttpRequest.newBuilder().timeout(Duration.ofSeconds(timeoutSeconds))
        request.customHeader?.let { headerRaw ->
            runCatching {
                val json = Json.parseToJsonElement(headerRaw).jsonObject
                for ((k, v) in json) reqBuilder.header(k, v.jsonPrimitive.content)
            }
        }
        if (method == "POST") {
            val body = (request.customBody ?: "")
                .replace("{{speakText}}", cleanText)
                .replace("{{speakVoice}}", request.voice)
                .replace("{{speakSpeed}}", speedMultiplier.toString())
            reqBuilder.uri(URI.create(resolvedUrl))
            reqBuilder.POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
        } else {
            reqBuilder.uri(URI.create(resolvedUrl))
            reqBuilder.GET()
        }

        val response = client.send(reqBuilder.build(), HttpResponse.BodyHandlers.ofInputStream())
        response.body().use { input ->
            if (response.statusCode() !in 200..299) {
                throw IllegalStateException("自定义 TTS 返回 HTTP ${response.statusCode()}")
            }
            val contentType = response.headers().firstValue("Content-Type")
                .orElse("audio/mpeg")
                .substringBefore(';')
                .trim()
                .lowercase()
            if (contentType !in setOf("audio/mpeg", "audio/mp3")) {
                throw IllegalArgumentException("自定义 TTS 必须返回 audio/mpeg，实际为 $contentType")
            }
            val buffer = ByteArray(8192)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                if (count > 0) onAudio(buffer.copyOf(count))
            }
            return contentType
        }
    }

    private fun xmlEscape(str: String): String {
        return buildString(str.length + 16) {
            for (ch in str) {
                when (ch) {
                    '&' -> append("&amp;")
                    '<' -> append("&lt;")
                    '>' -> append("&gt;")
                    '"' -> append("&quot;")
                    '\'' -> append("&apos;")
                    else -> append(ch)
                }
            }
        }
    }
}
