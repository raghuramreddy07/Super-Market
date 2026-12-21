import { Fragment, useEffect, useRef, useState } from 'react';
import { Send, Sparkles, X } from 'lucide-react';
import { apiRequest } from '../api/client.js';

export function AiAssistant() {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const trigger = useRef(null);
  const log = useRef(null);
  const input = useRef(null);

  useEffect(() => {
    if (open) log.current.scrollTop = log.current.scrollHeight;
  }, [open, turns, pending, error]);

  function close() {
    setOpen(false);
    trigger.current.focus();
  }

  async function send(event) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || pending) return;
    setPending(message);
    setDraft('');
    setError('');
    input.current.focus();
    try {
      const data = await apiRequest('/ai/chat', {
        method: 'POST',
        body: { message, history: turns.slice(-5) },
      });
      if (!data?.reply) throw new Error();
      setTurns((prev) => [...prev, { message, reply: data.reply }]);
    } catch (err) {
      setDraft(message);
      setError(err.status ? err.message : 'Unable to reach the assistant. Please try again.');
    } finally {
      setPending('');
    }
  }

  return (
    <div className="ai-assistant" onKeyDown={(e) => {
      if (open && e.key === 'Escape') close();
    }}>
      <button
        ref={trigger}
        className="notif-bell"
        aria-label="AI Supermarket Assistant"
        title="AI Supermarket Assistant"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Sparkles size={19} />
      </button>
      {open && (
        <section className="ai-panel" aria-labelledby="ai-title">
          <div className="spread">
            <h3 id="ai-title"><Sparkles size={18} /> AI Supermarket Assistant</h3>
            <button aria-label="Close assistant" onClick={close}><X size={20} /></button>
          </div>
          <div className="ai-log" role="log" aria-label="Conversation" ref={log}>
            <p>Ask about today’s sales, low stock, expiry dates, supplier balances or best sellers. Please leave out personal details.</p>
            {turns.map(({ message, reply }, index) => (
              <Fragment key={index}>
                <p className="ai-question">{message}</p>
                <p>{reply}</p>
              </Fragment>
            ))}
            {pending && <p className="ai-question">{pending}</p>}
            {pending && <span role="status">Thinking…</span>}
            {error && <span role="alert">{error}</span>}
          </div>
          <form onSubmit={send}>
            <input
              ref={input}
              autoFocus
              aria-label="Message"
              placeholder="Ask a question…"
              maxLength={2000}
              value={draft}
              readOnly={!!pending}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button className="btn btn-primary" disabled={!!pending || !draft.trim()}>
              <Send size={16} /> Send
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
