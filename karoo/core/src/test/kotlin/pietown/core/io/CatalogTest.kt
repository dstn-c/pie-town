package pietown.core.io

import kotlin.test.Test
import kotlin.test.assertEquals

class CatalogTest {
    @Test
    fun parsesCatalog() {
        val routes = Catalog.parse(
            """{"attribution":"x","routes":[
              {"id":"fc-steamboat","name":"Fort Collins to Steamboat","updateUrl":"https://pie-town-routes.pages.dev/fc-steamboat/latest.json",
               "version":5,"generatedAt":"t","bytes":11603,"stops":21,"lastStopMile":168,"raceStart":"2026-12-09","raceDays":45},
              {"id":"bad","updateUrl":"http://insecure/latest.json","version":1},
              {"id":"tour-divide-2027","name":"Tour Divide 2027","updateUrl":"https://pie-town-routes.pages.dev/tour-divide-2027/latest.json",
               "version":3,"bytes":517515,"stops":1183,"lastStopMile":2671,"raceStart":null,"raceDays":null,"addedBy":"Dustin C."}]}""",
        )
        assertEquals(listOf("fc-steamboat", "tour-divide-2027"), routes.map { it.id })
        assertEquals(168, routes[0].lastStopMile)
        assertEquals(517515L, routes[1].bytes)
        assertEquals(null, routes[0].addedBy)
        assertEquals("Dustin C.", routes[1].addedBy)
        assertEquals("https://pie-town-routes.pages.dev/catalog", Catalog.urlFor(routes[0].updateUrl))
    }

    @Test
    fun plansChunks() {
        assertEquals(listOf(0L until 90_000L, 90_000L until 180_000L, 180_000L until 200_000L), Chunks.plan(200_000))
        assertEquals(listOf(0L until 5L), Chunks.plan(5))
        assertEquals("https://h/r/r.v3.json?offset=90000&length=90000", Chunks.url("https://h/r/r.v3.json", 90_000L until 180_000L))
    }
}
