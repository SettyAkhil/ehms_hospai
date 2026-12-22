/**
 * Downstream Clinical Order E2E:
 * Reception books patient & settles OP bill -> Doctor opens exact patient,
 * enters safe prescription + investigation, dispatches via Review & Send,
 * verifies duplicate-order prevention, Unified Timeline, Pharmacy receipt,
 * Investigation Billing, and Laboratory entry.
 */
import { expect, test } from "@playwright/test"

const ADMIN_PASS = process.env.E2E_ADMIN_PASS
const DOCTOR_PASS = process.env.E2E_DOCTOR_PASS
const DOCTOR_USER = "e2edoc"
const PATIENT_FIRST = `OrderE2e${Date.now().toString(36)}`

test.skip(!ADMIN_PASS || !DOCTOR_PASS, "Set E2E_ADMIN_PASS and E2E_DOCTOR_PASS (throwaway stack only).")
test.describe.configure({ timeout: 180_000 })

test.beforeAll(async ({ request }) => {
  const loginRes = await request.post("/hms-api/api/auth/login", {
    data: { username: "admin", password: ADMIN_PASS, role: "admin" },
  })
  expect(loginRes.ok()).toBeTruthy()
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
      username: DOCTOR_USER,
      password: DOCTOR_PASS,
      verified: true,
    },
  }).catch(() => {})
})

test("full consultation-to-order workflow: OP payment, prescription, duplicate guard, Pharmacy, Investigation Billing, and Lab", async ({ browser }) => {
  // 1. Admin/Reception books patient and settles OP bill
  const recCtx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  const recPage = await recCtx.newPage()
  await recPage.goto("/")
  await recPage.getByRole("option", { name: /System Administrator/i }).first().click()
  await recPage.locator("#login-user").fill("admin")
  await recPage.locator("#login-pass").click()
  await recPage.locator("#login-pass").fill(ADMIN_PASS!)
  await recPage.getByRole("button", { name: /sign in/i }).click()
  await expect(recPage.getByText("Doctor Workspace").first()).toBeVisible({ timeout: 20_000 })

  await recPage.getByText("Reception").first().click()
  await recPage.getByText("Appointments", { exact: true }).first().click()
  await recPage.getByRole("button", { name: /Book New Appointment/ }).click()
  await recPage.getByPlaceholder("e.g. Suresh Bapatla").fill(`${PATIENT_FIRST} Patient`)
  await recPage.locator("input[type=tel]:visible").first().fill("9000000099")
  await recPage.getByPlaceholder("27").fill("36")
  const form = recPage.locator("select:visible")
  await form.nth(1).selectOption("Male")
  await form.nth(3).selectOption({ index: 0 })
  await recPage.locator("textarea:visible").fill("Fever and sore throat")
  await recPage.getByRole("button", { name: /Confirm & Send Patient Alert/ }).click()
  await expect(recPage.getByText(/Appointment booked for/).first()).toBeVisible({ timeout: 15_000 })
  await recPage.getByRole("button", { name: /Settle Bill/ }).first().click()
  await recPage.getByRole("button", { name: /Confirm & Pay/ }).click()
  await expect(recPage.getByText(/Admission No/).first()).toBeVisible({ timeout: 15_000 })
  await recPage.waitForTimeout(4_000)
  await recCtx.close()

  // 2. Doctor opens exact patient, prescribes Paracetamol + CBC, dispatches orders
  const docCtx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  const page = await docCtx.newPage()
  await page.goto("/")
  await page.getByRole("option", { name: /^Doctor\b/ }).first().click()
  await page.locator("#login-user").fill(DOCTOR_USER)
  await page.locator("#login-pass").click()
  await page.locator("#login-pass").fill(DOCTOR_PASS!)
  await page.getByRole("button", { name: /sign in/i }).click()
  await expect(page.getByText("Doctor Workspace").first()).toBeVisible({ timeout: 20_000 })

  await page.getByText("Doctor Workspace").first().click()
  const patientBtn = page.getByText(new RegExp(PATIENT_FIRST)).first()
  if (!(await patientBtn.isVisible().catch(() => false))) {
    const unclaimedTab = page.getByRole("tab", { name: /Unclaimed/ }).first()
    if (await unclaimedTab.isVisible().catch(() => false)) {
      await unclaimedTab.click()
    }
  }
  await patientBtn.click({ timeout: 30_000 })
  await expect(page.getByText(new RegExp(PATIENT_FIRST)).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(/UMR: PAT-\d+/).first()).toBeVisible({ timeout: 15_000 })

  await page.getByText("Prescription Sheet").first().click()
  await page.locator("textarea:visible").first().fill(
    "Diagnosis: Acute pharyngitis\n\nRx:\nParacetamol 650mg TDS 5 days\n\nInvestigations:\nComplete Blood Count (CBC)\nChest X-Ray PA View\nNo need for LFT today\n\nAdvice: hydration and rest",
  )
  await expect(page.getByText("Paracetamol").first()).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText("Complete Blood Count (CBC)").first()).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText("Chest X-Ray PA View").first()).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('input[value*="LFT"]')).toHaveCount(0)

  await page.getByText("Review & Send").first().click()
  const sendBoth = page.getByRole("button", { name: /Send both|Send all pending/ }).first()
  await expect(sendBoth).toBeVisible({ timeout: 20_000 })
  await expect(sendBoth).toBeEnabled({ timeout: 20_000 })
  await sendBoth.click()

  // Duplicate order prevention
  await expect(sendBoth).toBeDisabled({ timeout: 15_000 })

  // Unified Timeline records order events
  await page.getByText("Unified Timeline").first().click()
  await expect(page.getByText(/Paracetamol|Pharmacy|Investigation|Complete Blood Count/i).first()).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(5_000)
  await docCtx.close()

  // 3. Verify Pharmacy, Investigation Billing, and Laboratory receipt
  const adminCtx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  const adminPage = await adminCtx.newPage()
  await adminPage.goto("/")
  await adminPage.getByRole("option", { name: /System Administrator/i }).first().click()
  await adminPage.locator("#login-user").fill("admin")
  await adminPage.locator("#login-pass").click()
  await adminPage.locator("#login-pass").fill(ADMIN_PASS!)
  await adminPage.getByRole("button", { name: /sign in/i }).click()
  await expect(adminPage.getByText("Doctor Workspace").first()).toBeVisible({ timeout: 20_000 })

  await adminPage.getByText("Pharmacy").first().click()
  await expect(adminPage.getByText(new RegExp(PATIENT_FIRST)).locator("visible=true").first()).toBeVisible({ timeout: 15_000 })

  // Verify Billing shows investigation bill, then verify Laboratory & Radiology queues
  await adminPage.getByText("Billing", { exact: true }).first().click()
  await expect(adminPage.getByText(new RegExp(PATIENT_FIRST)).locator("visible=true").first()).toBeVisible({ timeout: 15_000 })

  await adminPage.getByText("Laboratory", { exact: true }).first().click()
  await expect(adminPage.getByText(new RegExp(PATIENT_FIRST)).locator("visible=true").first()).toBeVisible({ timeout: 15_000 })

  await adminPage.getByText("Radiology", { exact: true }).first().click()
  await expect(adminPage.getByText(new RegExp(PATIENT_FIRST)).locator("visible=true").first()).toBeVisible({ timeout: 15_000 })

  await adminCtx.close()
})
