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

  /**
   * The grades tab of one child's workspace, reached by CLICKING from Home.
   *
   * Deliberately not `page.goto`: that is a document load, which builds a new
   * QueryClient and so hides the very bug this spec exists for. The journey
   * has to be the client-side one a parent actually takes.
   */
  async openGradesByClicking(studentGuid: string): Promise<void> {
    await this.childCard(studentGuid).click();
    await this.page.waitForURL((url) => url.pathname === `/children/${studentGuid}`);
    await this.page.getByTestId('section-tab-grades').click();
    await this.page.waitForURL((url) => url.searchParams.get('section') === 'grades');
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
   *
   * A LOOP rather than one `goBack`, because the journey in between is a real
   * one -- Home, a child's workspace, a section tab -- and each of those is
   * its own history entry. Asserting a fixed number of steps would be
   * asserting the app's routing, which is not what this spec is about.
   */
  async goBackToSignIn(): Promise<void> {
    const submit = this.page.getByTestId('sign-in-submit');
    for (let step = 0; step < 8; step += 1) {
      if (await submit.isVisible()) break;
      await this.page.goBack();
    }
    await expect(submit).toBeVisible({ timeout: 15_000 });
  }
}
