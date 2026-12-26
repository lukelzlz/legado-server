package io.legado.server

import io.ktor.http.ContentType
import org.jsoup.Jsoup
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset

/** Decodes upstream rule input before any HTML/JSON parsing can lose the original bytes. */
internal object UpstreamTextDecoder {
    private val gb18030 = Charset.forName("GB18030")
    private const val HTML_SNIFF_BYTES = 4096

    fun decode(bytes: ByteArray, contentType: String?, explicitCharset: Charset?): String {
        explicitCharset?.let { return bytes.toString(it).removePrefix("\uFEFF") }
        when {
            bytes.startsWith(0xef, 0xbb, 0xbf) -> return String(bytes, 3, bytes.size - 3, Charsets.UTF_8)
            bytes.startsWith(0xfe, 0xff) -> return String(bytes, 2, bytes.size - 2, Charsets.UTF_16BE)
            bytes.startsWith(0xff, 0xfe) -> return String(bytes, 2, bytes.size - 2, Charsets.UTF_16LE)
        }
        // A declaration that cannot decode the bytes is not useful (some legacy sites incorrectly send UTF-8).
        declaredCharset(contentType)?.let { bytes.decodeStrict(it) }?.let { return it }
        htmlCharset(bytes)?.let { bytes.decodeStrict(it) }?.let { return it }
        return bytes.decodeStrict(Charsets.UTF_8)
            ?: bytes.decodeStrict(gb18030)
            ?: bytes.toString(Charsets.UTF_8)
    }

    private fun declaredCharset(contentType: String?): Charset? = contentType?.let {
        runCatching { ContentType.parse(it).parameter("charset") }.getOrNull()?.let(::webCharset)
    }

    private fun webCharset(label: String): Charset? {
        val name = label.trim().takeIf { it.isNotEmpty() } ?: return null
        // Web pages labelled GB2312 commonly contain characters from its GBK superset.
        val javaName = if (name.equals("GB2312", ignoreCase = true)) "GBK" else name
        return runCatching { Charset.forName(javaName) }.getOrNull()
    }

    private fun htmlCharset(bytes: ByteArray): Charset? {
        // Meta declarations are ASCII-compatible. Parse only an initial window, never rewrite the response.
        val prefix = String(bytes, 0, minOf(bytes.size, HTML_SNIFF_BYTES), Charsets.ISO_8859_1)
        if (!prefix.trimStart().startsWith('<') || !prefix.contains("<meta", ignoreCase = true)) return null
        for (meta in Jsoup.parse(prefix).head().select("meta[charset], meta[http-equiv][content]")) {
            webCharset(meta.attr("charset"))?.let { return it }
            if (meta.attr("http-equiv").trim().equals("content-type", ignoreCase = true)) {
                declaredCharset(meta.attr("content"))?.let { return it }
            }
        }
        return null
    }

    private fun ByteArray.startsWith(vararg signature: Int): Boolean =
        size >= signature.size && signature.indices.all { (this[it].toInt() and 0xff) == signature[it] }

    private fun ByteArray.decodeStrict(charset: Charset): String? = try {
        charset.newDecoder().decode(ByteBuffer.wrap(this)).toString()
    } catch (_: CharacterCodingException) {
        null
    }
}
