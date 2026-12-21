// MIC dictation using the browser's Web Speech API. Tap to start, tap to stop.
// Text goes into the text box as plain text and is never sent automatically.
// Asks for on-device recognition where the browser supports choosing it (processLocally);
// otherwise the browser's default recognizer is used. iOS Safari picks on-device itself when it can.
(function () {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  function createDictation({ onText, onState, onError, lang = 'en-US' }) {
    let rec = null, listening = false, baseText = '', finalText = '', interimText = '';

    const supported = !!SR;
    const state = s => { listening = s === 'listening'; onState && onState(s); };

    async function wantLocal(r) {
      if (!('processLocally' in r) || typeof SR.available !== 'function') return;
      try {
        const avail = await SR.available({ langs: [lang], processLocally: true });
        if (avail === 'available') r.processLocally = true;
      } catch { /* fall back to default recognizer */ }
    }

    async function start(existingText) {
      if (!supported) { onError && onError('Voice is not available on this device. Use the buttons or type.'); return; }
      if (listening) return;
      baseText = existingText ? existingText.trim() + ' ' : '';
      finalText = ''; interimText = '';
      rec = new SR();
      rec.lang = lang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      await wantLocal(rec);
      rec.onresult = ev => {
        interimText = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const t = ev.results[i][0].transcript;
          if (ev.results[i].isFinal) finalText += t; else interimText += t;
        }
        onText && onText((baseText + finalText + interimText).replace(/\s+/g, ' ').trim(), false);
      };
      rec.onerror = ev => {
        const msg = {
          'no-speech': "Didn't catch that. Try again or use the buttons.",
          'audio-capture': 'No microphone found. Use the buttons or type.',
          'not-allowed': 'Microphone permission is off. Use the buttons or type.',
          'service-not-allowed': 'Voice is turned off on this device. Use the buttons or type.',
          'network': 'Voice needs a connection right now. Use the buttons or type.',
        }[ev.error] || 'Voice failed. Use the buttons or type.';
        if (ev.error !== 'aborted') onError && onError(msg);
      };
      rec.onend = () => {
        // Fold any last interim words into the final text so nothing heard is lost.
        if (interimText) { finalText += interimText; interimText = ''; }
        onText && onText((baseText + finalText).replace(/\s+/g, ' ').trim(), true, finalText.trim());
        state('idle');
      };
      try { rec.start(); state('listening'); }
      catch (e) { state('idle'); onError && onError('Voice failed to start. Use the buttons or type.'); }
    }

    function stop() { if (rec && listening) { state('stopping'); rec.stop(); } }
    function toggle(existingText) { listening ? stop() : start(existingText); }

    return { supported, start, stop, toggle, isListening: () => listening };
  }

  window.createDictation = createDictation;
})();
