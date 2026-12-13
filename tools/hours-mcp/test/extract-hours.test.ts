import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractHoursFromHtml, fetchAndExtractHours } from "../src/extract-hours.ts";
import { checkHours } from "../src/opening-hours.ts";

describe("opening_hours strict validation", () => {
  it("accepts clean OSM opening_hours with zero warnings", () => {
    const res = checkHours("Mo-Fr 08:00-17:00; Sa 09:00-13:00");
    assert.equal(res.error, null);
    assert.equal(res.normalized, "Mo-Fr 08:00-17:00; Sa 09:00-13:00");
  });

  it("rejects loose syntax that triggers opening_hours warnings", () => {
    const res = checkHours("Mo-Fr 9am-5pm");
    assert.notEqual(res.error, null);
    assert.equal(res.normalized, null);
    assert.equal(res.suggestion, "Mo-Fr 09:00-17:00");
  });
});

describe("extractHoursFromHtml — JSON-LD", () => {
  it("parses JSON-LD openingHours string and normalizes 12h time", () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "GroceryStore",
            "name": "Pie Town Mercantile",
            "openingHours": "Mo-Fr 9am-5pm"
          }
        </script>
      </head></html>
    `;
    const res = extractHoursFromHtml(html);
    assert.ok(res.best);
    assert.equal(res.best.sourceType, "json-ld");
    assert.equal(res.best.confidence, "high");
    assert.equal(res.best.hours, "Mo-Fr 09:00-17:00");
  });

  it("parses JSON-LD openingHours array", () => {
    const html = `
      <script type="application/ld+json">
        {
          "@graph": [
            {
              "@type": "Restaurant",
              "openingHours": ["Mo-Fr 07:00-20:00", "Sa-Su 08:00-18:00"]
            }
          ]
        }
      </script>
    `;
    const res = extractHoursFromHtml(html);
    assert.ok(res.best);
    assert.equal(res.best.hours, "Mo-Fr 07:00-20:00; Sa,Su 08:00-18:00");
    assert.equal(res.best.confidence, "high");
  });

  it("parses JSON-LD openingHoursSpecification with Schema.org URLs and grouped days", () => {
    const html = `
      <script type="application/ld+json">
        {
          "@type": "BikeStore",
          "openingHoursSpecification": [
            {
              "@type": "OpeningHoursSpecification",
              "dayOfWeek": [
                "https://schema.org/Monday",
                "https://schema.org/Tuesday",
                "https://schema.org/Wednesday",
                "https://schema.org/Thursday",
                "https://schema.org/Friday"
              ],
              "opens": "09:00:00",
              "closes": "18:00:00"
            },
            {
              "@type": "OpeningHoursSpecification",
              "dayOfWeek": "https://schema.org/Saturday",
              "opens": "10:00",
              "closes": "16:00"
            },
            {
              "@type": "OpeningHoursSpecification",
              "dayOfWeek": "https://schema.org/Sunday",
              "opens": "00:00",
              "closes": "00:00"
            }
          ]
        }
      </script>
    `;
    const res = extractHoursFromHtml(html);
    assert.ok(res.best);
    assert.equal(res.best.hours, "Mo-Fr 09:00-18:00; Sa 10:00-16:00");
    assert.equal(res.best.sourceType, "json-ld");
    assert.equal(res.best.confidence, "high");
  });

  it("downgrades confidence and attaches warning when validFrom/validThrough seasonal bounds exist", () => {
    const html = `
      <script type="application/ld+json">
        {
          "openingHoursSpecification": [
            {
              "dayOfWeek": "Monday",
              "opens": "08:00",
              "closes": "17:00",
              "validFrom": "2026-06-01",
              "validThrough": "2026-09-30"
            }
          ]
        }
      </script>
    `;
    const res = extractHoursFromHtml(html);
    assert.ok(res.best);
    assert.equal(res.best.hours, "Mo 08:00-17:00");
    assert.equal(res.best.confidence, "low");
    assert.equal(res.best.warnings.length, 1);
  });
});

describe("extractHoursFromHtml — text hour blocks", () => {
  it("parses multi-line text hours block into canonical OSM opening_hours", () => {
    const html = `
      <section>
        <h2>Store Hours</h2>
        <p>Monday: 7:00 AM - 9:00 PM<br>
           Tuesday: 7:00 AM - 9:00 PM<br>
           Wednesday: 7:00 AM - 9:00 PM<br>
           Thursday: 7:00 AM - 9:00 PM<br>
           Friday: 7:00 AM - 9:00 PM<br>
           Saturday: 8:00 AM – 8:00 PM<br>
           Sunday: Closed</p>
      </section>
    `;
    const res = extractHoursFromHtml(html);
    assert.ok(res.best);
    assert.equal(res.best.sourceType, "text");
    assert.equal(res.best.confidence, "medium");
    assert.equal(res.best.hours, "Mo-Fr 07:00-21:00; Sa 08:00-20:00");
  });

  it("detects 24-hour text announcements", () => {
    const html = `<div>Convenience Store — Open 24 hours daily</div>`;
    const res = extractHoursFromHtml(html);
    assert.ok(res.best);
    assert.equal(res.best.hours, "24/7");
  });

  it("skips Happy Hour blocks and prefers main dining hours", () => {
    const html = `
      <section>
        <h3>Happy Hour</h3>
        <p>Daily 4pm - 6pm</p>
        <h3>Dining Hours</h3>
        <p>Monday - Friday: 4pm - 9pm<br>Saturday - Sunday: 10am - 9pm</p>
      </section>
    `;
    const res = extractHoursFromHtml(html);
    assert.ok(res.best);
    assert.equal(res.best.hours, "Mo-Fr 16:00-21:00; Sa,Su 10:00-21:00");
    assert.equal(res.candidates.length, 1);
  });

  it("rejects quoted customer reviews / comment-only strings masquerading as openingHours", () => {
    const html = `
      <script type="application/ld+json">
        {
          "@type": "Restaurant",
          "name": "Grotto Wood-Fired Grill",
          "openingHours": "\\"Easily the best dining experience in eureka springs! We&#x27;ll be back!\\""
        }
      </script>
    `;
    const res = extractHoursFromHtml(html);
    assert.equal(res.best, null);
    assert.equal(res.candidates.length, 0);
  });

  it("rejects non-http(s) URLs such as tel: links in fetchAndExtractHours", async () => {
    await assert.rejects(
      () => fetchAndExtractHours("tel:+15755551234"),
      /Only http\/https website URLs are allowed/,
    );
  });
});
