package io.legado.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Issue #107 回归：Legado 规则模板渲染。
 *
 * 复现对象取自真实的 `✨ 菠萝包轻小说[api]` 源（api.sfacg.com）：
 * - `searchUrl` 含 `{{page-1}}`（0 基分页）；
 * - `ruleSearch`/`ruleBookInfo` 用**裸键**（`novelName`/`authorName`）与 `init: data`；
 * - `tocUrl` 用 `{{$.novelId}}`；
 * - `ruleToc.chapterList` / `ruleContent.content` 用 `@js: JSON.parse(result)…`。
 *
 * 上述四类写法在修复前分别表现为：URL 不渲染（未发出请求 / 400）、书名变成字面量 `novelName`、
 * tocUrl 拼成 `/novels//dirs`（400）、以及 `JSON.parse` 拿到 Java Map 的 toString 而失败。
 */
class Issue107RuleTemplateRenderingTest {

    private val apiSource = """
        {
          "bookSourceUrl":"https://api.sfacg.com",
          "bookSourceName":"sfacg-api",
          "searchUrl":"/search/novels/result/new?q={{key}}&size=20&page={{page-1}}&expand=typeName",
          "ruleSearch":{
            "bookList":".novels[*]",
            "bookUrl":"/novels/{{$.novelId}}?expand=typeName",
            "name":"novelName",
            "author":"authorName",
            "coverUrl":"novelCover"
          },
          "ruleBookInfo":{
            "init":"data",
            "name":"novelName",
            "author":"authorName",
            "coverUrl":"novelCover",
            "tocUrl":"/novels/{{$.novelId}}/dirs"
          },
          "ruleToc":{
            "chapterList":"@js:let a=[];let j=JSON.parse(result).data;j.volumeList.forEach(function(v){v.chapterList.forEach(function(c){a.push({name:c.title,url:'/Chaps/'+c.chapId})})});a",
            "chapterName":"name",
            "chapterUrl":"url"
          },
          "ruleContent":{
            "content":"@js:JSON.parse(result).data.expand.content"
          }
        }
    """.trimIndent()

    @Test
    fun `searchUrl renders page-1 to zero-based page and parses bare-key json fields`() {
        val requested = mutableListOf<String>()
        val runner = RuleRunner { url ->
            requested += url
            """{"status":{"httpCode":200},"data":{"novels":[{"novelId":403929,"novelName":"满级魔帝","authorName":"致命足球","novelCover":"https://img.example/c.jpg"}]}}"""
        }

        val results = runner.search(apiSource, "全")

        assertEquals(1, results.size)
        val book = results.single()
        assertEquals("满级魔帝", book.name)
        assertEquals("致命足球", book.author)
        assertEquals("https://api.sfacg.com/novels/403929?expand=typeName", book.bookUrl)
        assertEquals("https://img.example/c.jpg", book.coverUrl)
        // `{{page-1}}` 在首页必须渲染成 0，且上游请求确实被发出。
        assertEquals("https://api.sfacg.com/search/novels/result/new?q=%E5%85%A8&size=20&page=0&expand=typeName", requested.single())
    }

    @Test
    fun `bookInfo init data makes bare keys and novelId template resolve`() {
        val runner = RuleRunner { url ->
            assertEquals("https://api.sfacg.com/novels/773281?expand=typeName", url)
            """{"status":{},"data":{"novelId":773281,"novelName":"卧底魔法少女，咱怎么成首席了？","authorName":"白家小芷","novelCover":"https://img.example/1.jpg"}}"""
        }

        val details = runner.details(apiSource, "https://api.sfacg.com/novels/773281?expand=typeName")

        assertEquals("卧底魔法少女，咱怎么成首席了？", details.name)
        assertEquals("白家小芷", details.author)
        assertEquals("https://img.example/1.jpg", details.coverUrl)
        // `init: data` 生效后 `{{$.novelId}}` 才能取到 773281，而不是拼出 `/novels//dirs`。
        assertEquals("https://api.sfacg.com/novels/773281/dirs", details.tocUrl)
    }

    @Test
    fun `toc and content scripts receive raw json so JSON_parse works`() {
        val tocJson = """{"status":{},"data":{"novelId":773281,"volumeList":[{"title":"第一卷","chapterList":[{"chapId":9679357,"title":"第一章"}]}]}}"""
        val chapJson = """{"status":{},"data":{"chapId":9679357,"expand":{"content":"咱好像要完蛋了。这是正文内容。"}}}"""
        val runner = RuleRunner { url ->
            when {
                url.endsWith("/dirs") -> tocJson
                url.contains("/Chaps/9679357") -> chapJson
                else -> error("unexpected url: $url")
            }
        }

        val chapters = runner.chapters(apiSource, "https://api.sfacg.com/novels/773281/dirs")
        assertEquals(1, chapters.size)
        assertEquals("第一章", chapters.single().title)
        assertEquals("https://api.sfacg.com/Chaps/9679357", chapters.single().url)

        val content = runner.content(apiSource, chapters.single().url)
        assertTrue(content.content.contains("这是正文内容"))
    }

    @Test
    fun `json path helpers distinguish paths from literal templates`() {
        assertEquals("$.novelName", normalizeJsonPath("novelName"))
        assertEquals("$.data.novels", normalizeJsonPath("data.novels"))
        assertEquals(".novels[*]", normalizeJsonPath(".novels[*]"))
        assertEquals("$..tagName", normalizeJsonPath("..tagName"))
        assertEquals("$.novelId", normalizeJsonPath("$.novelId"))

        assertTrue(looksLikeJsonPath("novelName"))
        assertTrue(looksLikeJsonPath("data.novels"))
        assertTrue(looksLikeJsonPath(".novels[*]"))
        assertTrue(looksLikeJsonPath("$.data"))
        assertFalse(looksLikeJsonPath("🏷️ 标签："))
        assertFalse(looksLikeJsonPath("VIP\n连载"))
        assertFalse(looksLikeJsonPath("https://x/y"))
    }

    @Test
    fun `composite template with resolved values is not mistaken for a json path`() {
        // `{{}}` 解析后是多行/带中文的字面量，必须原样返回，绝不能整串丢给 JsonPath。
        val kindNode = NodeValue.document("""{"data":{"signStatus":"VIP","point":8.7}}""").at("data")
        assertEquals("VIP/8.7分", kindNode.value("{{$.signStatus}}/{{$.point}}分"))
    }
}
