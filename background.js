const action = chrome.browserAction || chrome.action;

action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
});
