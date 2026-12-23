// Run in the main world of the local LinkedIn fixture on both engines.
async function checkLateProfile() {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const rect = id => document.getElementById(id).getBoundingClientRect();
  const gap = () => rect("after").top - rect("before").bottom;
  const theme = new CSSStyleSheet();
  theme.replaceSync("#after { font-weight: 700 }");
  document.adoptedStyleSheets = [theme, ...document.adoptedStyleSheets];
  // Neither the root nor the first two known placements can signal a resize.
  document.body.innerHTML = `
    <style>html, body { height: 100vh; margin: 0; overflow: hidden } #slot div { min-height: 250px }</style>
    <section hidden><iframe title="Advertisement"></iframe>
      <main><ul><li data-is-sponsored="true">Earlier card</li></ul></main></section>
    <section id="before">Profile</section><aside id="slot"></aside>
    <section id="after">Suggestions</section>`;
  await wait(1400);
  document.getElementById("slot").innerHTML =
    '<div><div><iframe id="late" title="Advertisement" src="about:blank" height="250"></iframe></div></div>';
  document.body.insertAdjacentHTML("beforeend",
    '<iframe id="ordinary" title="Profile preview" style="position:fixed" height="250"></iframe>');
  await wait(400);
  const transient = document.createElement("iframe");
  transient.title = "Advertisement";
  document.body.append(transient);
  transient.remove();
  await wait(350);
  const collapsed = () => !rect("late").height && Math.abs(gap()) < 1;
  if (!collapsed()) throw new Error("Initial late slot was visible");
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt === 2) {
      // Replacing a different observed placement must not lose this frame.
      const post = document.querySelector("main li");
      post.replaceWith(post.cloneNode(true));
      await wait(1400);
    }
    document.adoptedStyleSheets = [theme];
    if (rect("late").height < 250 || gap() < 250) throw new Error("Filter removal did not expose the slot");
    for (let i = 0; i < 60 && !collapsed(); i++) await wait(25);
    if (!collapsed()) throw new Error("Late slot remained visible after theme replacement " + (attempt + 1));
    if (!document.adoptedStyleSheets.includes(theme) || document.adoptedStyleSheets.length !== 2 ||
        getComputedStyle(document.getElementById("after")).fontWeight !== "700" ||
        !rect("before").height || !rect("after").height || rect("ordinary").height < 250) {
      throw new Error("Theme or neighboring content changed during recovery");
    }
  }
  // A fixed-height, frame-free route can still have a sponsored post.
  // After hydration only that post changes size when the site drops our sheet.
  document.body.innerHTML = '<style>html, body { height: 100vh; margin: 0; overflow: hidden }</style>' +
    '<main><div class="feed-shared-update-v2" id="sponsor"><span data-testid="promoted-badge">Paid</span>' +
    '<a href="/li/tscp/sct">Details</a></div><button id="keep">Settings</button></main>';
  location.hash = "post-only";
  await wait(1400);
  if (rect("sponsor").height || !rect("keep").height) throw new Error("Initial post filtering failed");
  document.adoptedStyleSheets = [theme];
  if (!rect("sponsor").height) throw new Error("Missing frame-free removal control");
  for (let i = 0; i < 60 && rect("sponsor").height; i++) await wait(25);
  if (rect("sponsor").height || !rect("keep").height || document.adoptedStyleSheets[0] !== theme) {
    throw new Error("Frame-free post or theme did not recover");
  }
  // Reusing a promoted card for an article, reply or nested post must
  // restore the content immediately, including after a dialog opens.
  const sponsor = document.getElementById("sponsor");
  const box = document.createElement("section");
  sponsor.append(box);
  for (const html of ['<article>Story</article>', '<div class="feed-shared-update-v2">Reply</div>',
    '<div data-view-name="feed-full-update">Reply</div>', '<form></form>', '<textarea></textarea>',
    '<div contenteditable></div>', '<div role="textbox"></div>', '<div role="dialog"></div>', '<dialog open></dialog>']) {
    box.innerHTML = html;
    if (!rect("sponsor").height || !rect("keep").height) throw new Error("Recycled content was hidden");
    box.replaceChildren();
    if (rect("sponsor").height) throw new Error("Recycled promotion stayed visible");
  }
  const dialog = document.createElement("dialog");
  box.append(dialog);
  if (rect("sponsor").height) throw new Error("Closed feedback exposed a promotion");
  dialog.open = true;
  if (!rect("sponsor").height) throw new Error("Open feedback was hidden");
  dialog.open = false;
  if (rect("sponsor").height) throw new Error("Closing feedback did not restore filtering");
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== theme);
  return true;
}
