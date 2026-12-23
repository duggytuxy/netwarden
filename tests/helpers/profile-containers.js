// Run in a disposable LinkedIn page. Use the same DOM on all three platforms.
async function checkProfileContainers(state = "exercise") {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = async (label, condition, measure = layout) => {
    for (let i = 0; i < 80; i++) {
      if (condition()) return;
      await wait(25);
    }
    throw new Error(label + " " + JSON.stringify(measure()));
  };
  const slot = '<div><div><iframe title="publicité" width="300" height="250" src="about:blank"></iframe>' +
    '<dialog><button>Options</button></dialog><dialog><input type="radio" name="reason" ' +
    'value="MemberDisinterestReason_SEEN_TOO_OFTEN"></dialog></div></div>';
  const byId = id => document.getElementById(id);
  if (state === "exercise") {
    document.body.innerHTML = '<style>body{margin:0} #nested{min-height:315px}</style>' +
      '<section id="profile">Profile</section><div id="host"></div><section id="settings">Settings</section>' +
      '<div id="nested"><iframe id="wrapper" src="about:blank" height="315"></iframe></div>' +
      '<section id="after">Suggestions</section><div id="direct"></div>';
    const root = byId("host").attachShadow({mode: "open"});
    const theme = new CSSStyleSheet();
    theme.replaceSync("div { min-height:250px } #control { font-weight:700; position:fixed; top:0 }");
    root.adoptedStyleSheets = [theme];
    root.innerHTML = slot + '<a href="/jobs/" id="control">Jobs</a>';
    // A shadow root can own the frame directly. In this case parentElement
    // is null even though the same-origin frame has loaded and is connected.
    const direct = byId("direct").attachShadow({mode: "open"});
    direct.innerHTML = '<iframe title="Advertisement" src="about:blank" height="250"></iframe>' +
      '<dialog><input type="radio" name="reason" value="MemberDisinterestReason_SEEN_TOO_OFTEN"></dialog>';
    byId("wrapper").contentDocument.body.innerHTML = slot;
    for (const frame of [root.querySelector("iframe"), direct.querySelector("iframe"),
      byId("wrapper").contentDocument.querySelector("iframe")]) {
      const child = frame.contentDocument;
      child.open();
      child.write('<!doctype html><button>Sponsored offer</button>');
      child.close();
    }
  }
  const root = byId("host").shadowRoot;
  let shadow = root.querySelector("iframe");
  const wrapper = byId("wrapper");
  const child = wrapper.contentDocument;
  const nested = child.querySelector("iframe");
  const rect = node => node.getBoundingClientRect();
  const layout = () => [
    rect(shadow).height, rect(byId("settings")).top - rect(byId("profile")).bottom,
    rect(wrapper).height, rect(byId("after")).top - rect(byId("settings")).bottom
  ];
  const hidden = () => layout().every(size => Math.abs(size) < 1) && root.adoptedStyleSheets.length === 2;
  const shown = () => layout().every(size => size >= 250);
  await check("Unexpected frame or reservation size", state === "shown" ? shown : hidden);
  if (state === "shown" && root.adoptedStyleSheets.length !== 1) throw new Error("Shadow sheet left behind");
  const direct = byId("direct").shadowRoot;
  const directFrame = direct.querySelector("iframe");
  const directHidden = () => !rect(directFrame).height && direct.adoptedStyleSheets.length === 1;
  const directShown = () => rect(directFrame).height >= 250 && !direct.adoptedStyleSheets.length;
  await check("Direct shadow child has the wrong protection state", state === "shown" ? directShown : directHidden);
  if (state === "exercise") {
    const detached = direct.adoptedStyleSheets[0];
    direct.adoptedStyleSheets = [];
    if (!directShown()) throw new Error("Missing direct shadow replacement control");
    await check("Restore a direct child after a theme change", directHidden);
    if (!detached.disabled) throw new Error("Detached direct child filter is still active");
    const theme = root.adoptedStyleSheets[0];
    for (let i = 0; i < 2; i++) {
      const previous = root.adoptedStyleSheets[1];
      root.adoptedStyleSheets = [theme];
      if (rect(shadow).height < 250) throw new Error("Missing theme replacement control");
      await check("Shadow placement returned after theme change " + (i + 1), hidden);
      if (root.adoptedStyleSheets[0] !== theme) throw new Error("Original theme was replaced");
      const current = root.adoptedStyleSheets[1];
      root.adoptedStyleSheets = [theme, previous];
      if (previous === current || !previous.disabled || rect(shadow).height < 250) {
        throw new Error("Restoring a previous theme must not revive an old filter");
      }
      root.adoptedStyleSheets = [theme, current];
      await check("Current shadow filter must still work", hidden);
    }
    const reservation = nested.parentElement;
    for (const parent of [reservation, reservation.parentElement, child.body]) {
      const extra = child.createTextNode("");
      parent.append(extra);
      await wait(30);
      extra.data = "Account settings";
      await check("Text must restore the wrapper", () => wrapper.offsetHeight > 0);
      extra.data = "";
      await check("Empty text must release the wrapper", hidden);
    }
    const dialog = child.querySelector("dialog");
    const form = child.createElement("form");
    form.innerHTML = '<input name="matches"><input name="nodeType">';
    dialog.replaceWith(form);
    await check("Named controls must restore the wrapper", () => wrapper.offsetHeight > 0);
    form.replaceWith(dialog);
    await check("Removed form must release the wrapper", hidden);
    child.head.innerHTML = '<meta name="adType" content="spotlight-right-rail">';
    await wait(30);
    dialog.open = true;
    await check("Open feedback must remain usable", () => wrapper.offsetHeight > 0 && dialog.offsetHeight > 0);
    dialog.open = false;
    await check("Closed feedback must release the wrapper", hidden);
    const link = child.createElement("a");
    link.href = "/settings/";
    link.textContent = "Settings";
    child.body.append(link);
    await check("Mixed frame must remain usable", () => wrapper.offsetHeight > 0 && rect(link).height > 0);
    link.remove();
    await check("Removing mixed content must release the wrapper", hidden);
    const reason = child.querySelector("input");
    reason.value = "ordinary";
    await check("An ordinary form must keep the wrapper", () => wrapper.offsetHeight > 0);
    reason.value = "MemberDisinterestReason_SEEN_TOO_OFTEN";
    await check("Feedback must release the wrapper", hidden);
    shadow.title = nested.title = "Profile preview";
    await check("Reused frames must be visible", shown);
    reason.value = "ordinary";
    await check("A legitimate nested preview must be visible", () => rect(nested).height >= 250);
    reason.value = "MemberDisinterestReason_SEEN_TOO_OFTEN";
    shadow.title = nested.title = "Advertisement";
    await check("Restored placements must collapse", hidden);
    const replacement = shadow.cloneNode(false);
    const parent = shadow.parentElement;
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, root.adoptedStyleSheets[1]];
    shadow.remove();
    await check("Detached frame must release its sheet", () => root.adoptedStyleSheets.length === 1);
    shadow = replacement;
    parent.prepend(shadow);
    await check("Fresh shadow frame must collapse", hidden);
  }
  const control = root.getElementById("control");
  if (!rect(control).height || getComputedStyle(control).fontWeight !== "700" ||
      !["profile", "settings", "after"].every(id => rect(byId(id)).height > 0)) {
    throw new Error("Page theme, account controls or profile content changed");
  }
  // Only the creator retains the closed root. Later calls measure the host.
  let closed;
  if (state === "exercise") {
    document.body.insertAdjacentHTML("beforeend", '<div id="component"></div><section id="divider">Links</section>' +
      '<div id="external"><div><iframe height="250"></iframe><dialog><button>Options</button></dialog>' +
      '<dialog><fieldset><div><div><input type="radio" name="reason" ' +
      'value="MemberDisinterestReason_ANNOYING_OR_NOT_INTERESTING"><label>One</label></div>' +
      '<div><input type="radio" name="reason" value="MemberDisinterestReason_SEEN_TOO_OFTEN">' +
      '<label>Two</label></div></div></fieldset></dialog></div></div>' +
      '<section id="end">Contacts</section><div id="reuse"><div><iframe id="ordinary" title="Preview" height="250">' +
      '</iframe></div></div>');
    closed = byId("component").attachShadow({mode: "closed"});
    const theme = new CSSStyleSheet();
    theme.replaceSync("div { min-height:250px }");
    closed.adoptedStyleSheets = [theme];
    closed.innerHTML = slot.replace("MemberDisinterestReason_SEEN_TOO_OFTEN", "ordinary");
    const feedback = byId("external").querySelector("dialog:last-child");
    byId("reuse").style.minHeight = "250px";
    byId("ordinary").parentElement.append(feedback.cloneNode(true));
    feedback.remove();
    byId("external").style.minHeight = "250px";
    const load = (frame, path) => new Promise(resolve => {
      const url = new URL(path, location.href);
      url.hostname = "destination.test";
      frame.addEventListener("load", resolve, {once: true});
      frame.src = url.href;
    });
    await Promise.all([load(byId("external").querySelector("iframe"), "/local-spotlight-frame"),
      load(byId("ordinary"), "/local-preview-frame")]);
    await wait(100);
    if (rect(byId("component")).height < 249 || rect(byId("external").querySelector("iframe")).height < 249) {
      throw new Error("Unconfirmed frames must stay visible before feedback arrives");
    }
    closed.querySelector("input").value = "MemberDisinterestReason_SEEN_TOO_OFTEN";
    byId("external").firstElementChild.append(feedback);
  }
  const component = byId("component");
  const external = byId("external").querySelector("iframe");
  const boundary = () => [
    rect(component).height, rect(byId("divider")).top - rect(byId("after")).bottom,
    rect(external).height, rect(byId("end")).top - rect(byId("divider")).bottom
  ];
  const collapsed = () => boundary().every(size => Math.abs(size) < 1);
  const restored = () => boundary().every(size => size >= 249);
  await check("Unexpected boundary layout", state === "shown" ? restored : collapsed, boundary);
  if (state === "shown" && document.querySelector("[data-netwarden-web-slot]")) {
    throw new Error("Web reservation hint left behind after deactivation");
  }
  if (component.shadowRoot !== null || external.contentDocument || byId("ordinary").contentDocument ||
      rect(byId("ordinary")).height < 249 || !rect(byId("end")).height) {
    throw new Error("Origin isolation or legitimate preview changed");
  }
  if (closed) {
    // Test all four reservation paths while the same frame and its neighbors
    // change. An open dialog or a control on either side keeps the box in flow.
    const rail = document.createElement("div");
    rail.innerHTML = '<div componentkey="auto-component-local"><div><div>' +
      '<dialog></dialog><iframe title="Advertisement"></iframe><dialog></dialog></div></div></div>';
    document.body.append(rail);
    const placement = rail.querySelector("iframe");
    const container = placement.parentElement;
    const boxes = [container, container.parentElement, rail.firstElementChild, rail];
    const released = () => boxes.every(box => getComputedStyle(box).display === "contents");
    const reserved = () => boxes.every(box => getComputedStyle(box).display === "block");
    try {
      await check("Closed dialogs should release all reservations", released);
      for (const neighbor of [placement.previousElementSibling, placement.nextElementSibling]) {
        neighbor.open = true;
        await check("An open dialog must keep its reservation", reserved);
        neighbor.open = false;
        await check("Closing feedback must release its reservation", released);
      }
      const action = document.createElement("button");
      for (const before of [true, false]) {
        container.insertBefore(action, before ? placement : null);
        await check("A neighboring button must keep its reservation", reserved);
        action.remove();
        await check("Removing the button must release the reservation", released);
      }
      placement.title = "Article";
      await check("An ordinary preview must keep its reservation", reserved);
    } finally {
      rail.remove();
    }
    const reused = byId("ordinary");
    const marker = document.createElement("template");
    marker.setAttribute("data-netwarden-profile-ad", "web");
    reused.append(marker);
    if (rect(reused).height < 249) throw new Error("A copied marker must not hide a preview");
    marker.remove();
    reused.removeAttribute("title");
    await check("Recycled web reservation must collapse", () => !rect(reused).height && !rect(byId("reuse")).height);
    reused.title = "Preview";
    await check("Recycled preview must return", () => rect(reused).height >= 249 && rect(byId("reuse")).height >= 249);
    const frame = closed.querySelector("iframe");
    const theme = closed.adoptedStyleSheets[0];
    if (rect(frame).height || closed.adoptedStyleSheets.length !== 2) throw new Error("Closed root not filtered");
    closed.adoptedStyleSheets = [theme];
    if (rect(frame).height < 249) throw new Error("Closed root did not lose its filter");
    await check("Closed component must recover", collapsed, boundary);
    if (theme !== closed.adoptedStyleSheets[0]) throw new Error("Component theme changed");
    frame.title = "Preview";
    await check("Reused component must remain visible", () => rect(component).height >= 249);
    frame.title = "Advertisement";
    const box = external.parentElement;
    const reason = box.querySelector("input");
    const original = reason.value;
    reason.value = "ordinary";
    external.setAttribute("data-netwarden-web-slot", "");
    await check("One reason alone must not hide a web frame", () => rect(external).height >= 249);
    external.removeAttribute("data-netwarden-web-slot");
    reason.value = original;
    await check("Both reasons must restore filtering", collapsed, boundary);
    const link = document.createElement("a");
    link.href = "/settings/";
    link.textContent = "Settings";
    box.append(link);
    await check("Mixed web placement must stay visible", () => rect(external).height >= 249 && rect(link).height);
    link.remove();
    box.querySelector("dialog").open = true;
    await check("Open feedback must stay usable", () => rect(external).height >= 249);
    box.querySelector("dialog").open = false;
    external.title = "Preview";
    await check("Reused web frame must stay visible", () => rect(external).height >= 249);
    external.removeAttribute("title");
    await check("Dedicated web placement must collapse again", collapsed, boundary);
    // The local blank wrapper can keep its own fixed height even when the
    // inner labeled frame has navigated to a different origin.
    await new Promise(resolve => {
      nested.addEventListener("load", resolve, {once: true});
      nested.src = external.src;
    });
    if (nested.contentDocument) throw new Error("Nested fixture must be cross-origin");
    await check("Nested web placement must release its outer frame", hidden);
    nested.title = "Profile preview";
    await check("Reused outer frame must be visible", () => rect(wrapper).height >= 249 && rect(nested).height >= 249);
    nested.title = "Advertisement";
    await check("Labeled web placement must collapse again", hidden);
  }
  // Only the fixture keeps references to these closed roots. Later settings
  // checks read the public hosts and the distance between adjacent controls.
  let paid, preview;
  if (state === "exercise") {
    document.body.insertAdjacentHTML("beforeend", '<aside><form><input name="localName"></form>' +
      '<section id="before-card">Account</section>' +
      '<div id="paid-card"></div><section id="after-card">Contacts</section><div id="preview-card"></div></aside>');
    function mount(id, source, title) {
      const root = byId(id).attachShadow({mode: "closed"});
      const theme = new CSSStyleSheet();
      theme.replaceSync("div { min-height:250px }");
      root.adoptedStyleSheets = [theme];
      const box = document.createElement("div");
      const outer = document.createElement("div");
      const frame = document.createElement("iframe");
      if (title) frame.title = title;
      frame.height = "250";
      const loaded = new Promise(resolve => frame.addEventListener("load", resolve, {once:true}));
      frame.src = source;
      box.append(frame, ...Array.from(external.parentElement.querySelectorAll("dialog"), d => d.cloneNode(true)));
      outer.append(box);
      if (id === "paid-card") {
        // A non-HTML namesake may match a CSS query before the real frame.
        const decoy = document.createElement("div");
        decoy.hidden = true;
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "iframe");
        icon.setAttribute("src", source);
        decoy.append(icon, ...Array.from(box.querySelectorAll("dialog"), d => d.cloneNode(true)));
        root.append(decoy);
      }
      root.append(outer);
      return {root, frame, theme, box, loaded};
    }
    paid = mount("paid-card", external.src);
    preview = mount("preview-card", byId("ordinary").src, "Profile preview");
    await Promise.all([paid.loaded, preview.loaded]);
    if (paid.frame.contentDocument || preview.frame.contentDocument) throw new Error("Missing frame isolation");
  }
  const combined = () => [
    rect(byId("paid-card")).height, rect(byId("after-card")).top - rect(byId("before-card")).bottom,
    rect(byId("preview-card")).height
  ];
  const visible = () => combined().every(size => size >= 249);
  const clean = () => combined().every((size, i) => i === 2 ? size >= 249 : Math.abs(size) < 1);
  await check("Unexpected closed web layout", state === "shown" ? visible : clean, combined);
  if (byId("paid-card").shadowRoot || byId("preview-card").shadowRoot) throw new Error("Closed root exposed");
  if (paid) {
    if (rect(paid.frame).height || rect(preview.frame).height < 249) throw new Error("Wrong foreign frame hidden");
    // The title and accessible name can change in separate tasks. Do not
    // require another frame load when the same box becomes a paid placement.
    const option = preview.box.querySelector("input");
    const initial = option.value;
    preview.frame.setAttribute("aria-label", "Profile preview");
    preview.frame.removeAttribute("title");
    await wait(50);
    if (!clean() || preview.root.adoptedStyleSheets.length !== 1) throw new Error("Named preview changed");
    option.value = "ordinary";
    preview.frame.removeAttribute("aria-label");
    await wait(50);
    if (!clean()) throw new Error("Missing feedback must preserve a recycled preview");
    option.value = initial;
    await check("Late feedback after relabeling must collapse", () => !rect(preview.frame).height, combined);
    preview.frame.title = "Profile preview";
    await check("Restoring a preview title must restore its box", clean, combined);
    const reason = paid.box.querySelector("input");
    const original = reason.value;
    reason.value = "ordinary";
    await check("A single choice must leave the component visible", visible, combined);
    reason.value = original;
    await check("Both reasons in a closed component must collapse", clean, combined);
    const dialog = paid.box.querySelector("dialog");
    dialog.open = true;
    await check("Open feedback must remain usable inside the component", visible, combined);
    dialog.open = false;
    paid.frame.title = "Profile preview";
    await check("A recycled component must stay visible", visible, combined);
    await wait(100);
    paid.root.adoptedStyleSheets = [paid.theme];
    await wait(100);
    if (!visible()) throw new Error("A theme change must preserve a recycled preview");
    paid.frame.removeAttribute("title");
    await check("A recycled placement must collapse", clean, combined);
    paid.root.adoptedStyleSheets = [paid.theme];
    if (!visible()) throw new Error("Missing theme replacement control in the closed web slot");
    await check("Closed web placement must recover after a theme change", clean, combined);
    if (paid.root.adoptedStyleSheets[0] !== paid.theme || !rect(preview.frame).height) {
      throw new Error("Closed component theme or preview changed");
    }
    // At the limit, leave the site's list in place. A later resize with
    // one available slot must preserve duplicate sheets in cascade order.
    const themes = [paid.theme, ...Array.from({length: 5}, () => new CSSStyleSheet()), paid.theme];
    const full = [...themes, new CSSStyleSheet()];
    const previousSheet = paid.root.adoptedStyleSheets[1];
    paid.root.adoptedStyleSheets = full;
    await wait(350);
    if (!visible() || full.some((sheet, i) => paid.root.adoptedStyleSheets[i] !== sheet) ||
        paid.root.adoptedStyleSheets.length !== 8) throw new Error("Full theme list changed");
    paid.root.adoptedStyleSheets = themes;
    paid.frame.style.height = "260px";
    await check("Remaining component sheet slot was not used", clean, combined);
    const repaired = paid.root.adoptedStyleSheets;
    if (!previousSheet.disabled || repaired.length !== 8 || themes.some((sheet, i) => repaired[i] !== sheet) ||
        repaired[7] === previousSheet) throw new Error("Component theme order changed during restoration");
    paid.frame.style.removeProperty("height");
    paid.root.adoptedStyleSheets = [paid.theme, repaired[7]];
    if (typeof paid.box.moveBefore === "function") {
      // Move the existing frame while labeled, then lose the sheet while it
      // shares a box with a control. Returning can be silent at document level.
      paid.frame.title = "Article";
      await check("Named frame must be visible before a move", visible, combined);
      await wait(100);
      const mixed = document.createElement("div");
      const settings = document.createElement("button");
      settings.textContent = "Settings";
      const children = [...paid.box.children];
      paid.box.before(mixed);
      for (const child of children) mixed.moveBefore(child, null);
      mixed.append(settings);
      paid.box.remove();
      await wait(100);
      paid.root.adoptedStyleSheets = [paid.theme];
      paid.frame.removeAttribute("title");
      await wait(100);
      if (!rect(settings).height || !rect(paid.frame).height || !rect(preview.frame).height) {
        throw new Error("Mixed destination lost a control or preview");
      }
      mixed.before(paid.box);
      for (const child of children) paid.box.moveBefore(child, null);
      mixed.remove();
      await check("Moving back must restore filtering without reloading", clean, combined);
    }
    // Force both bounded fallback paths on the subsequent pause and resume.
    for (let i = 0; i < 64; i++) byId("paid-card").parentElement.append(document.createElement("i"));
    for (let i = 0; i < 3; i++) paid.root.append(document.createElement("i"));
  }
  return true;
}
