/**
 * SmartRx V2 Doctor Workspace: every step at four screen widths, with an automated accessibility scan on each.
 * Needs the doctor and patient that smartrx-case-review.spec.ts creates, so run that first. Throwaway stack only (see that file):
 *   E2E_BASE_URL=http://127.0.0.1:18443 E2E_DOCTOR_PASS=... npx playwright test smartrx-v2-layout
 * An automated scan finds only part of the accessibility problems (no keyboard walk-through, no screen reader): it does not replace a manual check.
 */
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

const DOCTOR_PASS = process.env.E2E_DOCTOR_PASS
const ADMIN_PASS = process.env.E2E_ADMIN_PASS
test.skip(!DOCTOR_PASS, "Set E2E_DOCTOR_PASS (throwaway stack only).")

test.beforeAll(async ({ request }) => {
  if (!ADMIN_PASS) return
  const loginRes = await request.post("/hms-api/api/auth/login", {
    data: { username: "admin", password: ADMIN_PASS, role: "admin" },
  })
  if (!loginRes.ok()) return
  const state = await request.storageState()
  const csrf = state.cookies.find((c) => c.name === "csrf_token")?.value || ""
  const headers = csrf ? { "X-CSRF-Token": csrf } : {}
  await request.post("/hms-api/api/admin/doctors", {
    headers,
    data: {
      name: "Dr. E2E Tester",
      qualification: "M.D. General Medicine",
      department: "General Medicine",
      room: "Room 1",
      consultation_fee: 300,
      emp_id: "E2E-DOC-1",
      username: "e2edoc",
      password: DOCTOR_PASS,
      verified: true,
    },
  }).catch(() => {})
  await request.post("/hms-api/api/op/visits", {
    headers,
    data: {
      patient: { name: "Layout", last_name: "Fixture", age: 35, gender: "Female", phone: "9000000002" },
      appointment: { department: "General Medicine", doctor_name: "Dr. E2E Tester", chief_complaint: "Layout check" },
    },
  }).catch(() => {})
})
test.describe.configure({ timeout: 120_000 })

const WIDTHS = [
  { name: "desktop", width: 1500, height: 950 },
  { name: "laptop", width: 1024, height: 768 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "phone", width: 390, height: 844 },
]
const STEPS = ["Patient History & Vitals", "Consultation & Notes", "Prescription Sheet", "Review & Send", "Unified Timeline"]
// below 1024px the step buttons show a short label instead of the full one
const SHORT: Record<string, string> = { "Patient History & Vitals": "Patient", "Consultation & Notes": "Consultation", "Prescription Sheet": "Prescription", "Review & Send": "Review", "Unified Timeline": "Timeline" }

async function openPatient(page: Page) {
  await page.goto("/")
  await page.getByRole("option", { name: /^Doctor\b/ }).first().click()
  await page.locator("#login-user").fill("e2edoc")
  await page.locator("#login-pass").click()
  await page.locator("#login-pass").fill(DOCTOR_PASS!)
  await page.getByRole("button", { name: /sign in/i }).click()
  await expect(page.getByRole("button", { name: "Toggle navigation menu" })).toBeVisible({ timeout: 20_000 })
  // on a narrow screen the sidebar is a thin rail until the menu button is pressed
  const rail = await page.locator("aside[aria-label='Main navigation']").evaluate((el) => el.getBoundingClientRect().width).catch(() => 999)
  if (rail < 100) await page.getByRole("button", { name: "Toggle navigation menu" }).click()
  await page.waitForTimeout(600)
  await page.getByText("Doctor Workspace").locator("visible=true").first().click({ timeout: 10_000 })
  await page.getByText(/MRN: PAT-\d+/).first().click({ timeout: 30_000 })
  await expect(page.getByText(/UMR: PAT-\d+/).first()).toBeVisible({ timeout: 15_000 })
}

for (const size of WIDTHS) {
  test(`${size.name} (${size.width}px): every step fits the screen and has no serious accessibility violation`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height } })
    const page = await context.newPage()
    await openPatient(page)
    const problems: string[] = []
    for (const step of STEPS) {
      await page.getByText(size.width >= 1024 ? step : SHORT[step], { exact: true }).locator("visible=true").first().click()
      await page.waitForTimeout(600)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      if (overflow > 1) problems.push(`${step}: the page is ${overflow}px wider than the screen`)
      const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
      for (const v of scan.violations.filter((x) => x.impact === "serious" || x.impact === "critical")) {
        problems.push(`${step}: [${v.impact}] ${v.id} - ${v.help} (${v.nodes.length} element(s), e.g. ${v.nodes[0]?.target?.join(" ")})`)
      }
    }
    console.log(`\n== ${size.name} ${size.width}px ==\n` + (problems.length ? problems.join("\n") : "no problems found"))
    expect(problems, problems.join("\n")).toEqual([])
    await context.close()
  })
}
