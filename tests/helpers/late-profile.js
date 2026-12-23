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
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== theme);
  return true;
}
