package io.legado.server

import io.ktor.http.*
import io.ktor.server.application.*
import io.ktor.server.request.*
import io.ktor.server.response.*

object ServerMessages {
    const val DEFAULT_LOCALE = "zh-CN"

    val SUPPORTED_LOCALES = setOf("zh-CN", "en-US")

    private val bundles: Map<String, Map<String, String>> = mapOf(
        "zh-CN" to mapOf(
            "unauthenticated" to "请先登录",
            "csrf_invalid" to "请求验证失败",
            "invalid_credentials" to "密码错误",
            "rate_limited" to "尝试过于频繁，请稍后再试",
            "invalid_text" to "朗读文本不能为空",
            "tts_session_not_found" to "朗读会话不存在",
            "tts_failed" to "语音合成失败",
            "invalid_tts_action" to "不支持的朗读操作",
            "source_execution_failed" to "书源执行失败",
            "invalid_backup" to "备份文件无效",
            "invalid_path" to "路径无效",
            "not_found" to "未找到请求的资源",
            "invalid_group" to "分组名称不能为空",
            "group_not_found" to "分组不存在",
            "invalid_browser_result" to "设置结果格式无效",
            "browser_session_expired" to "内置浏览器会话已失效，请重新打开设置中心",
            "invalid_settings_result" to "设置结果无法识别",
            "import_url_required" to "请填写书源地址",
            "import_url_scheme" to "仅支持 HTTP(S) 地址",
            "import_target_blocked" to "拒绝访问内网或本机地址",
            "import_payload_too_large" to "书源文件超出大小上限",
            "import_content_invalid" to "该地址返回的内容不是有效的书源 JSON",
            "import_empty" to "未从该地址解析出任何书源",
            "import_ticket_expired" to "预览已过期，请重新拉取",
            "import_selection_empty" to "没有选中任何可导入的书源",
            "invalid_locale" to "不支持的语言代码",
            "unsupported_format" to "不支持的文件格式",
            "file_too_large" to "文件超出大小限制",
            "empty_selection" to "请先选择需要操作的书源",
            "invalid_action" to "无效的批量操作",
            "batch_failed" to "批量操作失败",
            "invalid_keyword" to "请输入搜索关键词",
            "invalid_subscription" to "订阅地址或标识无效",
            "invalid_id" to "缺少有效的 ID 标识",
            "invalid_rule" to "规则匹配模式不能为空",
            "invalid_content" to "缺少书源或章节地址",
            "invalid_bookshelf" to "书架数据或书籍标识无效",
            "invalid_book" to "缺少文件路径",
            "invalid_progress" to "阅读进度数据无效",
            "invalid_request" to "无效的请求参数",
            "missing_parameter" to "缺少必要参数",
            "tts_session_busy" to "朗读队列已满",
            "group_exists" to "分组已存在或创建失败",
            "group_error" to "重命名分组失败",
            "read_failed" to "读取文件失败",
            "too_large" to "文件超过大小限制",
        ),
        "en-US" to mapOf(
            "unauthenticated" to "Authentication required",
            "csrf_invalid" to "CSRF token validation failed",
            "invalid_credentials" to "Invalid password",
            "rate_limited" to "Too many attempts, please try again later",
            "invalid_text" to "Speech text cannot be empty",
            "tts_session_not_found" to "TTS session not found",
            "tts_failed" to "Speech synthesis failed",
            "invalid_tts_action" to "Unsupported TTS action",
            "source_execution_failed" to "Book source execution failed",
            "invalid_backup" to "Invalid backup package",
            "invalid_path" to "Invalid path",
            "not_found" to "Requested resource not found",
            "invalid_group" to "Group name cannot be empty",
            "group_not_found" to "Group not found",
            "invalid_browser_result" to "Invalid settings result format",
            "browser_session_expired" to "Built-in browser session expired, please reopen the settings center",
            "invalid_settings_result" to "Unrecognizable settings result",
            "import_url_required" to "Please enter a book source URL",
            "import_url_scheme" to "Only HTTP(S) URLs are supported",
            "import_target_blocked" to "Access to local or private network addresses is blocked",
            "import_payload_too_large" to "The book source file exceeds the size limit",
            "import_content_invalid" to "The URL did not return valid book source JSON",
            "import_empty" to "No book sources were parsed from this URL",
            "import_ticket_expired" to "The preview expired, please fetch again",
            "import_selection_empty" to "No importable book sources were selected",
            "invalid_locale" to "Unsupported language code",
            "unsupported_format" to "Unsupported file format",
            "file_too_large" to "File exceeds size limit",
            "empty_selection" to "Please select sources to operate on",
            "invalid_action" to "Invalid batch operation",
            "batch_failed" to "Batch operation failed",
            "invalid_keyword" to "Please enter a search keyword",
            "invalid_subscription" to "Invalid subscription URL or ID",
            "invalid_id" to "Missing valid ID",
            "invalid_rule" to "Rule pattern cannot be empty",
            "invalid_content" to "Missing book source or chapter URL",
            "invalid_bookshelf" to "Invalid bookshelf data or book identifier",
            "invalid_book" to "Missing file path",
            "invalid_progress" to "Invalid reading progress data",
            "invalid_request" to "Invalid request parameter",
            "missing_parameter" to "Missing required parameter",
            "tts_session_busy" to "TTS playback queue is full",
            "group_exists" to "Group already exists or creation failed",
            "group_error" to "Failed to rename group",
            "read_failed" to "Failed to read file",
            "too_large" to "File exceeds size limit",
        ),
    )

    fun matchLocale(header: String?): String {
        if (header.isNullOrBlank()) return DEFAULT_LOCALE
        val tokens = header.split(',').map { it.substringBefore(';').trim().lowercase() }
        for (tag in tokens) {
            when {
                tag.startsWith("zh") -> return "zh-CN"
                tag.startsWith("en") -> return "en-US"
            }
        }
        return DEFAULT_LOCALE
    }

    fun normalizeLocale(locale: String?): String? {
        if (locale.isNullOrBlank()) return null
        val lower = locale.trim().lowercase()
        return when {
            lower == "zh-cn" || lower == "zh" || lower == "zh-hans" -> "zh-CN"
            lower == "en-us" || lower == "en" || lower == "en-gb" -> "en-US"
            else -> null
        }
    }

    fun resolve(code: String, rawMessage: String, acceptLanguage: String?): String {
        val locale = matchLocale(acceptLanguage)
        val bundle = bundles[locale] ?: bundles[DEFAULT_LOCALE] ?: return rawMessage
        return bundle[code] ?: rawMessage.ifBlank { code }
    }
}

suspend fun ApplicationCall.respondApiError(
    status: HttpStatusCode,
    code: String,
    fallbackMessage: String = "",
) {
    val acceptLang = request.headers[HttpHeaders.AcceptLanguage]
    val message = ServerMessages.resolve(code, fallbackMessage, acceptLang)
    respond(status, ApiError(code = code, message = message))
}
