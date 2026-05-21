const puppeteer = require('puppeteer');

(async () => {
  const browser = await puppeteer.launch({ headless: false });
  const page = await browser.newPage();

  // 1. Expose a secure channel to stream the minimized diffs back to Node.js
  await page.exposeFunction('streamDiffToBackend', (diffData) => {
    console.log('\n--- [SENDING TO BEDROCK LLM] ---');
    console.log(JSON.stringify(diffData, null, 2));
    // Here is where you would invoke your Bedrock Client:
    // bedrock.invokeModel({ modelId: 'anthropic.claude-3...', body: JSON.stringify(diffData) })
  });

  // 2. Inject the Observer and XPath generator on every hard navigation
  await page.evaluateOnNewDocument(() => {
    
    // Helper function to generate an absolute XPath for any DOM node
    function getAbsoluteXPath(element) {
      if (!element || element.nodeType !== Node.ELEMENT_NODE) {
        if (element && element.parentNode) return getAbsoluteXPath(element.parentNode);
        return '';
      }
      if (element === document.body) return '/html/body';
      if (element === document.documentElement) return '/html';

      let siblingIndex = 1;
      let sibling = element.previousSibling;
      while (sibling) {
        if (sibling.nodeType === Node.ELEMENT_NODE && sibling.tagName === element.tagName) {
          siblingIndex++;
        }
        sibling = sibling.previousSibling;
      }
      
      const tagName = element.tagName.toLowerCase();
      return `${getAbsoluteXPath(element.parentNode)}/${tagName}[${siblingIndex}]`;
    }

    // Helper to extract a tiny, structural summary of an added/removed element
    function getCompactSnippet(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent.trim() ? `TEXT: "${node.textContent.trim().substring(0, 100)}"` : '';
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        const idAttr = node.id ? ` id="${node.id}"` : '';
        const classAttr = node.className ? ` class="${node.className}"` : '';
        const textContext = node.innerText ? ` text="${node.innerText.trim().substring(0, 50)}"` : '';
        return `<${node.tagName.toLowerCase()}${idAttr}${classAttr}${textContext}>`;
      }
      return '';
    }

    window.setupMutationObserver = function() {
      if (window.__myObserverActive) return;

      const targetNode = document.body || document.documentElement;
      if (!targetNode) {
        setTimeout(window.setupMutationObserver, 50);
        return;
      }

      const observer = new MutationObserver((mutationsList) => {
        const batchDiffs = [];

        for (const mutation of mutationsList) {
          const xpath = getAbsoluteXPath(mutation.target);

          // Case A: Text/Character Data Changed
          if (mutation.type === 'characterData') {
            const newValue = mutation.target.textContent.trim();
            const oldValue = mutation.oldValue ? mutation.oldValue.trim() : '';
            
            if (oldValue !== newValue) {
              batchDiffs.push({
                type: 'text_change',
                xpath: xpath,
                before: oldValue.substring(0, 200),
                after: newValue.substring(0, 200)
              });
            }
          }
          
          // Case B: HTML Structure Changed (Elements added or removed)
          else if (mutation.type === 'childList') {
            const added = Array.from(mutation.addedNodes)
              .map(getCompactSnippet)
              .filter(Boolean);
              
            const removed = Array.from(mutation.removedNodes)
              .map(getCompactSnippet)
              .filter(Boolean);

            if (added.length > 0 || removed.length > 0) {
              batchDiffs.push({
                type: 'structure_change',
                parentXpath: xpath,
                addedNodes: added,
                removedNodes: removed
              });
            }
          }
        }

        // If we captured real diffs, stream them out of the browser context
        if (batchDiffs.length > 0) {
          window.streamDiffToBackend(batchDiffs);
        }
      });

      observer.observe(targetNode, {
        childList: true,
        subtree: true,
        characterData: true,
        characterDataOldValue: true // Vital for capturing the "Before" text state
      });

      window.__myObserverActive = true;
    };

    window.setupMutationObserver();
  });

  // 3. Handle SPA / Soft Navigations cleanly
  page.on('framenavigated', async (frame) => {
    if (frame === page.mainFrame()) {
      await page.evaluate(() => {
        if (typeof window.setupMutationObserver === 'function') {
          window.setupMutationObserver();
        }
      }).catch(() => {});
    }
  });

  // --- TEST SCENARIO ---
  await page.goto('https://example.com'); 

  // Simulate a realistic DOM change (Adding an element and changing text)
  console.log('\nTriggering a simulated live page update...');
  await page.evaluate(() => {
    // 1. Change existing text
    const header = document.querySelector('h1');
    if (header) header.textContent = 'Updated Dynamic Title!';

    // 2. Append a new structured element
    const container = document.querySelector('div');
    if (container) {
      const alertDiv = document.createElement('div');
      alertDiv.className = 'notification-alert';
      alertDiv.id = 'alert-99';
      alertDiv.innerHTML = '<p>Your flight has been delayed.</p>';
      container.appendChild(alertDiv);
    }
  });

  // Keep browser open briefly to view output stream
  await new Promise(r => setTimeout(r, 4000));
  await browser.close();
})();
