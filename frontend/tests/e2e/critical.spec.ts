import { expect, test } from "@playwright/test"
import AxeBuilder from "@axe-core/playwright"

const ADMIN_USER = process.env.E2E_ADMIN_USER || "admin"
const ADMIN_PASS = process.env.E2E_ADMIN_PASS || "Admin@2026!7"

test.describe("HospAI Critical Paths & Accessibility", () => {
  test("login screen loads without serious/critical axe violations", async ({ page }) => {
    await page.goto("/")
    await expect(
      page.getByRole("heading", { name: /Universal Hospital Management System/i }),
    ).toBeVisible()
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze()
    const seriousOrCritical = results.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    )
    expect(seriousOrCritical).toEqual([])
  })

  test("role selection advances to credentials and announces invalid login", async ({ page }) => {
    await page.goto("/")
    await page.getByRole("option", { name: /System Administrator/i }).click()
    await expect(page.getByPlaceholder("e.g. admin")).toBeVisible()
    await page.getByPlaceholder("e.g. admin").fill(ADMIN_USER)
    await page.getByPlaceholder("Enter your password").click()
    await page.getByPlaceholder("Enter your password").fill("Wrong!Pass123")
    await page.getByRole("button", { name: /sign in/i }).click()
    await expect(page.getByText(/Invalid|locked|credentials/i).first()).toBeVisible({ timeout: 10_000 })
  })

  test("admin can sign in, open dashboard, and pass axe checks", async ({ page }) => {
    test.skip(!process.env.E2E_ADMIN_PASS, "Set E2E_ADMIN_PASS for seeded throwaway DB e2e run")
    await page.goto("/")
    await page.getByRole("option", { name: /System Administrator/i }).click()
    await page.getByPlaceholder("e.g. admin").fill(ADMIN_USER)
    await page.getByPlaceholder("Enter your password").click()
    await page.getByPlaceholder("Enter your password").fill(ADMIN_PASS)
    await page.getByRole("button", { name: /sign in/i }).click()

    await expect(page.getByText(/Dashboard|Administration/i).first()).toBeVisible({ timeout: 15_000 })

    // Run axe on authenticated dashboard
    const dashA11y = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze()
    const seriousDash = dashA11y.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    )
    expect(seriousDash).toEqual([])
  })
})
