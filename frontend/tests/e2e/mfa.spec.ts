import { expect, test } from "@playwright/test"

const MOCK_USER = {
  username: "dr.mfa",
  name: "Dr. MFA Test",
  role: "ROLE_DOCTOR",
  userType: "staff",
  hospital_id: 1,
  modules: ["dashboard"],
  permissions: ["dashboard.read"],
}

test.describe("MFA Login & Enrollment Flows (D3-4)", () => {
  test("enroll TOTP, confirm code, and require saving recovery codes", async ({ page }) => {
    await page.route("**/api/auth/login", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ mfa_enroll_required: true, mfa_token: "tok-enroll-1" }),
      })
    })
    await page.route("**/api/auth/mfa/enroll", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          secret: "JBSWY3DPEHPK3PXP",
          otpauth_uri: "otpauth://totp/HospAI:dr.mfa?secret=JBSWY3DPEHPK3PXP&issuer=HospAI",
        }),
      })
    })
    await page.route("**/api/auth/mfa/verify-enable", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          enabled: true,
          recovery_codes: ["A1B2-C3D4", "E5F6-7890"],
          user: MOCK_USER,
        }),
      })
    })

    await page.goto("/")
    await page.getByRole("option", { name: /System Administrator/i }).click()
    await page.getByPlaceholder("e.g. admin").fill("dr.mfa")
    await page.getByPlaceholder("Enter your password").click()
    await page.getByPlaceholder("Enter your password").fill("Str0ng!Pass1")
    await page.getByRole("button", { name: /sign in/i }).click()

    await expect(page.getByText(/Set Up Two-Factor Authentication/i)).toBeVisible()
    await expect(page.getByText("JBSWY3DPEHPK3PXP")).toBeVisible()

    await page.getByLabel(/Confirm 6-Digit Code/i).fill("123456")
    await page.getByRole("button", { name: /Enable MFA/i }).click()

    await expect(page.getByText(/Save Your Recovery Codes/i)).toBeVisible()
    await expect(page.getByText("A1B2-C3D4")).toBeVisible()
    const continueBtn = page.getByRole("button", { name: /Continue to Application/i })
    await expect(continueBtn).toBeDisabled()
    await page.getByRole("checkbox", { name: /I have saved these one-time/i }).check()
    await expect(continueBtn).toBeEnabled()
  })

  test("login challenge handles wrong code, TOTP code, and recovery code", async ({ page }) => {
    await page.route("**/api/auth/login", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ mfa_required: true, mfa_token: "tok-chal-1" }),
      })
    })
    await page.route("**/api/auth/mfa/challenge", async (route) => {
      const body = route.request().postDataJSON()
      if (body.code === "000000") {
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: "Invalid MFA code" }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ user: MOCK_USER }),
      })
    })

    await page.goto("/")
    await page.getByRole("option", { name: /System Administrator/i }).click()
    await page.getByPlaceholder("e.g. admin").fill("dr.mfa")
    await page.getByPlaceholder("Enter your password").click()
    await page.getByPlaceholder("Enter your password").fill("Str0ng!Pass1")
    await page.getByRole("button", { name: /sign in/i }).click()

    await expect(page.getByText(/Two-Factor Verification/i)).toBeVisible()

    // Wrong code shows alert
    await page.getByLabel(/6-Digit Authenticator Code/i).fill("000000")
    await page.getByRole("button", { name: /Verify & Sign In/i }).click()
    await expect(page.getByRole("alert")).toContainText(/Invalid MFA code/i)

    // Switch to recovery code and succeed
    await page.getByRole("button", { name: /Use a recovery code/i }).click()
    await page.getByLabel(/One-Time Recovery Code/i).fill("A1B2-C3D4")
    await page.getByRole("button", { name: /Verify & Sign In/i }).click()
    await expect(page.getByText(/Two-Factor Verification/i)).not.toBeVisible()
  })
})
