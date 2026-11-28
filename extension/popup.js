const go = document.getElementById('go'), st = document.getElementById('st'), sc = document.getElementById('scroll');
chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'progress') st.textContent = m.text; });
go.onclick = async () => {
  go.disabled = true; st.textContent = 'Starting…';
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const r = await chrome.runtime.sendMessage({ type: 'scan', tabId: tab.id, scroll: sc.checked });
  st.textContent = r && r.ok ? r.text : 'Failed: ' + ((r && r.error) || 'unknown error');
  go.disabled = false;
};
