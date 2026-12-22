/**
 * SmartRx AI Case Review, end to end in a real browser: administrator creates a doctor, reception books a new patient, the doctor takes the
 * patient, writes a prescription sheet for a penicillin-allergic patient, asks for the AI review, and decides.
 *
 * It creates records, so run it ONLY against a throwaway stack (own database, own sync data folder), never the live app:
 *   E2E_BASE_URL=http://127.0.0.1:18443  E2E_ADMIN_PASS=...  E2E_DOCTOR_PASS=...  npx playwright test smartrx-case-review
 * Skipped unless both passwords are set. The doctor password must satisfy the password policy; it is only used to create and sign in the
 * throwaway doctor. The vLLM may be up or down: the test asserts the engine's findings either way, and AI content only when it answered.
 */
import { expect, test, type Browser, type Page } from "@playwright/test"

const ADMIN_PASS = process.env.E2E_ADMIN_PASS
const DOCTOR_PASS = process.env.E2E_DOCTOR_PASS
const DOCTOR_USER = "e2edoc"
const PATIENT_FIRST = `E2e${Date.now().toString(36)}`

test.skip(!ADMIN_PASS || !DOCTOR_PASS, "Set E2E_ADMIN_PASS and E2E_DOCTOR_PASS (throwaway stack only).")
test.describe.configure({ mode: "serial", timeout: 180_000 })

async function signIn(page: Page, role: RegExp, user: string, pass: string) {
  await page.goto("/")
  await page.getByRole("option", { name: role }).first().click()
  await page.locator("#login-user").fill(user)
  await page.locator("#login-pass").click()
  await page.locator("#login-pass").fill(pass)
  await page.getByRole("button", { name: /sign in/i }).click()
  await expect(page.getByText("Doctor Workspace").first()).toBeVisible({ timeout: 20_000 })
}

async function as(browser: Browser, role: RegExp, user: string, pass: string) {
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  const page = await context.newPage()
  await signIn(page, role, user, pass)
  return { context, page }
}

test("administrator creates the doctor, reception books a new patient", async ({ browser }) => {
  const { context, page } = await as(browser, /System Administrator/i, "admin", ADMIN_PASS!)

  await page.getByText("Administration").first().click()
  await page.getByRole("button", { name: /Add Doctor/ }).click()
  await page.getByPlaceholder("e.g. Dr. P. R. K. Varma").fill("Dr. E2E Tester")
  await page.getByPlaceholder("e.g. M.D., D.M. (Cardiology)").fill("M.D. General Medicine")
  await page.locator("select:visible").nth(2).selectOption({ label: "General Medicine" })
  await page.getByPlaceholder("e.g. Room 201").fill("Room 1")
  await page.getByPlaceholder("e.g. 500").fill("300")
  await page.getByPlaceholder("e.g. IMP-201").fill("E2E-DOC-1")
  await page.getByPlaceholder("e.g. prkvarma").fill(DOCTOR_USER)
  await page.getByPlaceholder("Min. 8 characters").fill(DOCTOR_PASS!)
  const verified = page.locator("input[type=checkbox]:visible").last()
  if (!(await verified.isChecked())) await verified.check()
  await page.getByRole("button", { name: /Save Doctor Profile/ }).click()
  await expect(page.getByText(`@${DOCTOR_USER}`)).toBeVisible({ timeout: 15_000 })

  // reception books a new patient's appointment: this registers the patient, assigns the visit to the doctor and raises the OP bill
  await page.getByText("Reception").first().click()
  await page.getByText("Appointments", { exact: true }).first().click()
  await page.getByRole("button", { name: /Book New Appointment/ }).click()
  await page.getByPlaceholder("e.g. Suresh Bapatla").fill(`${PATIENT_FIRST} Patient`)
  await page.locator("input[type=tel]:visible").first().fill("9000000001")
  await page.getByPlaceholder("27").fill("34")
  const form = page.locator("select:visible")
  await form.nth(1).selectOption("Female")
  await form.nth(3).selectOption({ index: 0 })
  await page.locator("textarea:visible").fill("Fever and sore throat for 3 days")
  await page.getByRole("button", { name: /Confirm & Send Patient Alert/ }).click()
  await expect(page.getByText(/Appointment booked for/).first()).toBeVisible({ timeout: 15_000 })
  // booking opens the OP bill; until reception collects the fee the visit is on payment hold and the doctor does not see the patient
  await page.getByRole("button", { name: /Settle Bill/ }).first().click()
  await page.getByRole("button", { name: /Confirm & Pay/ }).click()
  await expect(page.getByText(/Admission No/).first()).toBeVisible({ timeout: 15_000 })     // the printed receipt
  // the browser's data reaches the server (and so the doctor's browser) on a short delay: let it flush before this session is closed
  await page.waitForTimeout(6_000)
  await context.close()
})

test("the doctor reviews a penicillin-allergic prescription: the engine's finding comes first, the AI is advisory, the decision is recorded", async ({ browser }) => {
  const { context, page } = await as(browser, /^Doctor\b/, DOCTOR_USER, DOCTOR_PASS!)

  await page.getByText("Doctor Workspace").first().click()
  // the visit was assigned to this doctor when it was booked: it is in the queue
  await page.getByText(/MRN: PAT-\d+/).first().click({ timeout: 30_000 })
  await expect(page.getByText(new RegExp(PATIENT_FIRST)).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(/UMR: PAT-\d+/).first()).toBeVisible({ timeout: 15_000 })
  const umr = ((await page.getByText(/UMR: PAT-\d+/).first().innerText()).match(/PAT-\d+/) ?? [""])[0]
  expect(umr).not.toBe("")

  // the allergy goes through the app's own endpoint, as the screen's allergy editor does
  const saved = await page.evaluate(async (id) => {
    const csrf = (document.cookie.match(/(?:^|;\s*)csrf_token=([^;]+)/) ?? [])[1] ?? ""
    const res = await fetch(`/hms-api/api/smartrx/patients/${id}/allergies`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf }, body: JSON.stringify({ text: "Penicillin", severity: "severe" }) })
    return res.status
  }, umr)
  expect([200, 201]).toContain(saved)
  await page.reload()
  await page.getByText("Doctor Workspace").first().click()
  await page.getByText(/MRN: PAT-\d+/).first().click()           // the patient just taken, the only one in this doctor's queue

  await page.getByText("Prescription Sheet").first().click()
  await page.locator("textarea:visible").first().fill(
    "Diagnosis: Acute pharyngitis\n\nRx:\nAmoxicillin 500mg TDS 5 days\nParacetamol 650mg TDS 5 days\n\nInvestigations:\nComplete Blood Count (CBC)\n\nAdvice: warm saline gargles, review in 5 days",
  )
  await expect(page.getByText("Amoxicillin").first()).toBeVisible()

  // the AI review now sits inside the main SmartRx review, on the Review & Send step
  await page.getByText("Review & Send").first().click()
  await page.getByRole("button", { name: /Review with AI/ }).click()

  // 1. the engine's finding is there whatever the model does: a critical allergy conflict naming the medicine
  await expect(page.getByRole("button", { name: /Review again/ }).first()).toBeVisible({ timeout: 120_000 })    // the review finished (answered or unavailable)
  const dialog = page.getByRole("dialog", { name: /SmartRx clinical review/ })
  await expect(dialog.getByText(/Critical Allergy Conflict: Penicillins/).first()).toBeVisible()
  await expect(dialog.getByText(/Amoxicillin/).first()).toBeVisible()

  // 2. what the review was based on is shown, and says where the allergy came from
  await page.getByRole("tab", { name: /Evidence/ }).click()
  await page.getByText("What this review was based on").first().click({ timeout: 90_000 })
  await expect(dialog.getByText(/Penicillin/).locator("visible=true").first()).toBeVisible()

  // 3. the AI never calls the conflicting medicine appropriate or praises it
  const body = await page.locator("body").innerText()
  expect(body).not.toMatch(/Well supported prescribing[\s\S]{0,400}Amoxicillin/)

  // 4. the doctor's decision is recorded
  await dialog.getByRole("tab", { name: /Decision/ }).click()
  await page.getByRole("button", { name: /I have read this/ }).first().click()
  await expect(page.getByText(/Recorded:/).first()).toBeVisible({ timeout: 10_000 })
  await context.close()
})
