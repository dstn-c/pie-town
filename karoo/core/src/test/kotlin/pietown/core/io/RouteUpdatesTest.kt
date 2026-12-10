package pietown.core.io

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RouteUpdatesTest {
    private val sha = "a".repeat(64)
    private fun manifestJson(version: Int = 3, file: String = "fc-steamboat.v$version.json", bytes: Long = 21624, routeId: String = "fc-steamboat") =
        """{"routeId":"$routeId","version":$version,"generatedAt":"2026-12-09T23:10:00Z","file":"$file","bytes":$bytes,"sha256":"$sha","extra":1}"""

    @Test
    fun parsesAValidManifest() {
        val m = RouteManifest.parse(manifestJson())
        assertEquals("fc-steamboat", m.routeId)
        assertEquals(3, m.version)
        assertEquals(21624L, m.bytes)
        assertEquals(
            "https://pietown.pages.dev/fc-steamboat/fc-steamboat.v3.json",
            m.fileUrl("https://pietown.pages.dev/fc-steamboat/latest.json"),
        )
    }

    @Test
    fun rejectsBadManifests() {
        assertFailsWith<IllegalArgumentException> { RouteManifest.parse(manifestJson(file = "../evil.json")) }
        assertFailsWith<IllegalArgumentException> { RouteManifest.parse(manifestJson(file = "fc-steamboat.v4.json")) }
        assertFailsWith<IllegalArgumentException> { RouteManifest.parse(manifestJson(version = 0)) }
        assertFailsWith<IllegalArgumentException> { RouteManifest.parse(manifestJson(routeId = "Bad ID")) }
        assertFailsWith<IllegalArgumentException> { RouteManifest.parse("[]") }
        assertFailsWith<IllegalArgumentException> { RouteManifest.parse(manifestJson().replace(sha, "xyz")) }
    }

    @Test
    fun decides() {
        val url = "https://h/fc-steamboat/latest.json"
        val m = RouteManifest.parse(manifestJson(version = 3))
        assertEquals(UpdateDecision.UpToDate, RouteUpdates.decide(url, m, "fc-steamboat", 3))
        assertEquals(UpdateDecision.UpToDate, RouteUpdates.decide(url, m, "fc-steamboat", 5))
        assertTrue(RouteUpdates.decide(url, m, "other", 1) is UpdateDecision.Ignore)
        val d = RouteUpdates.decide(url, m, "fc-steamboat", 2) as UpdateDecision.Download
        assertEquals("https://h/fc-steamboat/fc-steamboat.v3.json", d.url)
        assertTrue(d.small)
        val big = RouteManifest.parse(manifestJson(bytes = 792_011))
        assertTrue(!(RouteUpdates.decide(url, big, "fc-steamboat", 2) as UpdateDecision.Download).small)
    }

    @Test
    fun verifiesDownloads() {
        val body = """{"routeId":"fc-steamboat","version":3,"generatedAt":"2026-12-09T23:10:00Z","updateUrl":"https://h/fc-steamboat/latest.json","pois":[]}"""
        val f = File.createTempFile("route", ".json").apply { writeText(body); deleteOnExit() }
        val realSha = f.inputStream().use { RouteUpdates.sha256(it) }
        val good = RouteManifest("fc-steamboat", 3, "x", "fc-steamboat.v3.json", f.length(), realSha)
        val route = RouteUpdates.verify(f, good)
        assertEquals("https://h/fc-steamboat/latest.json", route.updateUrl)
        assertFailsWith<IllegalArgumentException> { RouteUpdates.verify(f, good.copy(bytes = f.length() + 1)) }
        assertFailsWith<IllegalArgumentException> { RouteUpdates.verify(f, good.copy(sha256 = sha)) }
        assertFailsWith<IllegalArgumentException> { RouteUpdates.verify(f, good.copy(version = 4, file = "fc-steamboat.v4.json")) }
    }

    @Test
    fun sha256OfKnownInput() {
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            RouteUpdates.sha256("abc".byteInputStream()),
        )
    }

    @Test
    fun catalogPicksNewestRouteThenHighestVersion() {
        assertNull(RouteCatalog.pick(emptyList()))
        val pushed = RouteCandidate("route.json", "fc-steamboat", 1, modifiedMs = 100)
        val v2 = RouteCandidate("routes/fc-steamboat.v2.json", "fc-steamboat", 2, modifiedMs = 200)
        val v3 = RouteCandidate("routes/fc-steamboat.v3.json", "fc-steamboat", 3, modifiedMs = 150)
        assertEquals(v3, RouteCatalog.pick(listOf(pushed, v2, v3)))
        // Pushing a different route over USB switches to it.
        val td = RouteCandidate("route.json", "tour-divide-2027", 1, modifiedMs = 300)
        assertEquals(td, RouteCatalog.pick(listOf(td, v2, v3)))
        assertEquals("fc-steamboat" to 12, RouteCatalog.parseName("fc-steamboat.v12.json"))
        assertNull(RouteCatalog.parseName("fc-steamboat.v12.json.tmp"))
    }
}
