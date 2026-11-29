import { Locator, Page, expect } from '@playwright/test';

/**
 * The two surfaces `staleness.spec.ts` needs, and nothing else.
 *
 * It exists because that spec's claim is about WHICH PARENT'S numbers are on
 * screen, which no existing page object can express: `ChildWorkspacePage`
 * navigates by URL, and the point here is a client-side journey with no
 * reload, because a reload is what makes the bug disappear.
 */
export class StalenessPage {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** The grades tab of one child's workspace, reached by URL. */
  async openGrades(studentGuid: string): Promise<void> {
    await this.page.goto(`/children/${studentGuid}?section=grades&behavior=all`);
    await expect(this.gradesSection).toBeVisible({ timeout: 15_000 });
  }

  get gradesSection(): Locator {
    return this.page.getByTestId('grades-section');
  }

  gradeItem(id: string): Locator {
    return this.page.getByTestId(`grades-item-${id}`);
  }

  childCard(studentGuid: string): Locator {
    return this.page.getByTestId(`child-card-${studentGuid}`);
  }

  /**
   * Back to the sign-in form WITHOUT a reload.
   *
   * `page.goto` would create a new document and therefore a new QueryClient,
   * which is precisely the thing that hides the bug under test: the client is
   * a module singleton and survives client-side navigation.
   */
  async goBackToSignIn(): Promise<void> {
    await this.page.goBack();
    await expect(this.page.getByTestId('sign-in-submit')).toBeVisible({ timeout: 15_000 });
  }
}
