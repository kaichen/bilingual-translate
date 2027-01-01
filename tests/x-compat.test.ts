import { beforeEach, describe, expect, it, vi } from "vitest";
import { collectTranslationTargets, getTranslationTargetSourceText, grabAllNode, grabTranslationTarget } from "../entrypoints/main/dom";
import { getXScanRoots } from "../entrypoints/main/site-rules/x-timeline";

vi.mock("@/entrypoints/main/trans", () => ({
  handleBtnTranslation: vi.fn(),
}));

const xUrl = "https://x.com/home";
const xPhotoUrl = "https://x.com/hu_yifei/status/2066925930271166549/photo/1";
const xArticleUrl = "https://x.com/poteto/status/2094457600259842065";

function setXUrl(url = xUrl) {
  (window as Window & { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL(url);
}

function renderTimeline() {
  document.body.innerHTML = `
    <main role="main">
      <section data-testid="primaryColumn">
        <article data-testid="tweet">
          <div data-testid="User-Name">
            <span>Jane Doe</span>
            <span>@jane</span>
            <time>1h</time>
          </div>
          <div data-testid="tweetText" lang="en">This is the first tweet body that should be translated.</div>
          <div role="group" aria-label="Post actions">
            <button data-testid="reply">Reply</button>
            <span>12</span>
          </div>
        </article>
        <article data-testid="tweet">
          <div data-testid="tweetText" lang="en">Outer tweet text.</div>
          <div role="link" aria-label="Quoted post">
            <div data-testid="tweetText" lang="en">Quoted tweet text.</div>
          </div>
        </article>
        <div data-testid="tweetTextarea_0">Compose draft should not translate.</div>
        <aside data-testid="sidebarColumn">
          <div data-testid="tweetText">Sidebar copy should not translate.</div>
        </aside>
      </section>
    </main>
  `;
}

describe("X.com site compatibility rule", () => {
  beforeEach(() => {
    setXUrl();
    document.body.innerHTML = "";
  });

  it("selects tweet bodies without usernames, metadata, actions, compose boxes, or sidebars", () => {
    renderTimeline();

    expect(grabAllNode(document.body).map(node => node.textContent?.trim())).toEqual([
      "This is the first tweet body that should be translated.",
      "Outer tweet text.",
      "Quoted tweet text.",
    ]);
  });

  it("finds tweet bodies from newly appended timeline nodes", () => {
    renderTimeline();
    const primaryColumn = document.querySelector('[data-testid="primaryColumn"]') as HTMLElement;
    const addedTweet = document.createElement("article");
    addedTweet.setAttribute("data-testid", "tweet");
    addedTweet.innerHTML = `
      <div data-testid="User-Name">@new_user</div>
      <div data-testid="tweetText" lang="en">A newly loaded tweet after scrolling.</div>
    `;

    primaryColumn.append(addedTweet);

    expect(collectTranslationTargets(addedTweet).map(getTranslationTargetSourceText)).toEqual([
      "A newly loaded tweet after scrolling.",
    ]);
  });

  it("selects long tweet bodies that exceed the generic text limit", () => {
    const longTweetText = `Silver falls despite the Iran war. ${"Market liquidity contagion keeps moving through every position. ".repeat(90)}`.trim();
    expect(longTweetText.length).toBeGreaterThan(4096);

    document.body.innerHTML = `
      <main role="main">
        <section data-testid="primaryColumn">
          <article data-testid="tweet">
            <div data-testid="User-Name">@metals</div>
            <div data-testid="tweetText" lang="en">${longTweetText}</div>
          </article>
        </section>
      </main>
    `;

    expect(collectTranslationTargets(document.body).map(getTranslationTargetSourceText)).toEqual([
      longTweetText,
    ]);
  });

  it("selects X article body blocks without selecting embedded media", () => {
    setXUrl(xArticleUrl);
    document.body.innerHTML = `
      <main role="main">
        <article data-testid="tweet">
          <div data-testid="twitter-article-title">The Complete Guide to pstack Pt. 1</div>
          <div data-testid="longformRichTextComponent" class="public-DraftEditor-content">
            <div>
              <div class="longform-unstyled">
                <div class="public-DraftStyleDefault-block public-DraftStyleDefault-ltr">
                  <span>Article body paragraph with <a href="https://x.ai/pstack">an inline link</a>.</span>
                </div>
              </div>
              <section><img alt="Article illustration" src="/article.png" /></section>
              <div class="heading-wrapper"><h1 class="longform-header-one">Verification is all you need</h1></div>
              <ul class="public-DraftStyleDefault-ul">
                <li class="longform-unordered-list-item">Seed a development database</li>
                <li class="longform-unordered-list-item">Create a test user</li>
              </ul>
              <blockquote class="longform-blockquote">
                <div class="public-DraftStyleDefault-block">Use the control app to verify the change.</div>
              </blockquote>
            </div>
          </div>
        </article>
      </main>
    `;

    expect(collectTranslationTargets(document.body).map(getTranslationTargetSourceText)).toEqual([
      "The Complete Guide to pstack Pt. 1",
      "Article body paragraph with an inline link.",
      "Verification is all you need",
      "Seed a development database",
      "Create a test user",
      "Use the control app to verify the change.",
    ]);
  });

  it("selects article blocks and replies in the X layout without data-testid", () => {
    setXUrl("https://x.com/oxidativestate/status/2135459143511359999");
    document.body.innerHTML = `
      <main>
        <article>
          <h1 data-article-part="title">An article title</h1>
          <div data-article-part="byline">Jane Doe</div>
          <div data-article-part="body"><div class="x-article-body"><div data-article-body-html>
            <p dir="auto"><span>A paragraph with </span><strong>emphasis</strong>.</p>
            <figure><p>Embedded media</p></figure>
            <h3 dir="auto">A section heading</h3>
            <ul><li>A list item</li></ul>
            <blockquote>A quotation</blockquote>
          </div></div></div>
        </article>
        <section><article role="none">
          <div dir="auto">Reply author</div>
          <div dir="auto" class="whitespace-pre-wrap letterforms-chirp"><span>A reply without lang.</span></div>
          <div aria-hidden="true" class="whitespace-pre-wrap letterforms-chirp">Compose a reply</div>
        </article></section>
      </main>
    `;

    expect(getXScanRoots()).toEqual([document.querySelector("main")]);
    expect(collectTranslationTargets(document.body).map(getTranslationTargetSourceText)).toEqual([
      "An article title", "A paragraph with emphasis.", "A section heading", "A list item", "A quotation",
      "A reply without lang.",
    ]);
    const hovered = grabTranslationTarget(document.querySelector("strong"));
    expect(hovered && hovered.host).toBe(document.querySelector("p"));
  });

  it("selects tweet bodies from the photo view conversation rail without translating media or controls", () => {
    setXUrl(xPhotoUrl);
    document.body.innerHTML = `
      <main role="main">
        <div role="dialog" aria-label="Image">
          <img alt="technical report screenshot" src="/paper.png" />
        </div>
      </main>
      <aside aria-label="Conversation">
        <section aria-label="Timeline: Conversation">
          <article data-testid="tweet">
            <div data-testid="User-Name">
              <span>Yifei Hu</span>
              <span>@hu_yifei</span>
              <time>12:48 AM · Jun 17, 2026</time>
            </div>
            <div data-testid="tweetText" lang="en">you call this a technical report?</div>
            <div role="group" aria-label="Post actions">
              <button data-testid="reply">5</button>
              <button data-testid="like">70</button>
              <a href="/hu_yifei/status/2066925930271166549/analytics">24.4K Views</a>
            </div>
          </article>
          <div data-testid="tweetTextarea_0">Post your reply</div>
          <article data-testid="tweet">
            <div data-testid="User-Name">@reply_user · 14h</div>
            <div data-testid="tweetText" lang="en">the sidebar reply should be translated too.</div>
          </article>
        </section>
      </aside>
    `;

    expect(collectTranslationTargets(document.body).map(getTranslationTargetSourceText)).toEqual([
      "you call this a technical report?",
      "the sidebar reply should be translated too.",
    ]);
  });

  it("keeps recommendation and trend sidebars ignored after allowing photo conversation asides", () => {
    document.body.innerHTML = `
      <main role="main">
        <article data-testid="tweet">
          <div data-testid="tweetText" lang="en">Timeline tweet should translate.</div>
        </article>
      </main>
      <aside aria-label="Who to follow">
        <div data-testid="tweetText" lang="en">Suggested user copy should not translate.</div>
      </aside>
      <aside aria-label="Timeline: Trending now">
        <div data-testid="tweetText" lang="en">Trending copy should not translate.</div>
      </aside>
    `;

    expect(collectTranslationTargets(document.body).map(getTranslationTargetSourceText)).toEqual([
      "Timeline tweet should translate.",
    ]);
  });
});
