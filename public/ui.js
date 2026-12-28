import { LIMITS, splitDuplicates, splitLink } from './shared.js';
import { html, useEffect, useRef, useState } from './vendor/htm-preact.js';

/** Custom cards can hold up to five characters, which need smaller, narrower text. */
export const cardClass = (value) => (value.length > 2 ? `card chars-${Math.min(value.length, 5)}` : 'card');

export function Field({ label, hint, children }) {
  return html`<label class="field"><span>${label}</span>${children}${hint && html`<small>${hint}</small>`}</label>`;
}

/** Browsers accept spaces in a required field; this does not. Returns a message, or '' if all is well. */
export function blankField(form) {
  const blank = [...form.elements].find((el) => el.required && !el.value.trim());
  if (!blank) return '';
  blank.focus();
  return `${blank.closest('label').querySelector('span').textContent} can't be empty.`;
}

/**
 * Modal dialog. With onSubmit it is a form; without, it only has a Close button.
 * check may return a message, and onSubmit may return false when offline. Both keep the
 * dialog open with everything typed so far.
 */
export function Dialog({ title, submit, danger, check, onSubmit, onClose, children }) {
  const ref = useRef();
  const [problem, setProblem] = useState('');
  useEffect(() => { ref.current.showModal(); }, []);
  function submitted(event) {
    event.preventDefault();
    const found = blankField(event.target) || check?.() || '';
    setProblem(found);
    if (found) return;
    if (onSubmit?.() === false) {
      setProblem('You are offline. Nothing was saved. Try again once you are reconnected.');
      return;
    }
    ref.current.close();
  }
  return html`
    <dialog ref=${ref} onClose=${onClose} aria-label=${title}>
      <form class="stack" onSubmit=${submitted}>
        <h2>${title}</h2>
        ${children}
        ${problem && html`<p class="error" role="alert">${problem}</p>`}
        <div class="row end">
          ${danger}
          <button type="button" onClick=${() => ref.current.close()}>${onSubmit ? 'Cancel' : 'Close'}</button>
          ${onSubmit && html`<button class="primary">${submit}</button>`}
        </div>
      </form>
    </dialog>`;
}

/** Asks for a second click instead of opening another dialog. */
export function DeleteButton({ label, onDelete }) {
  const [armed, setArmed] = useState(false);
  return html`<button type="button" class="danger push" onBlur=${() => setArmed(false)}
    onClick=${() => (armed ? onDelete() : setArmed(true))}>${armed ? 'Click again to delete' : label}</button>`;
}

/** Only the fields that differ from what the form started with. */
export function changedFields(before, after) {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => value !== before[key]));
}

export function StoryDialog({ team, story, send, onClose }) {
  const [title, setTitle] = useState(story.title);
  const [link, setLink] = useState(story.link);
  const [notes, setNotes] = useState(story.notes);
  const [estimate, setEstimate] = useState(story.estimate ?? '');
  const [opened] = useState(story);
  const storyId = story.id;
  const check = () => (link.trim() && !/^https?:\/\/[^\s/]+/i.test(link.trim())
    ? 'The link must start with http:// or https://.' : '');
  function save() {
    const changes = changedFields(opened, { title, link, notes, estimate: estimate || null });
    return Object.keys(changes).length ? send('editStory', { storyId, ...changes }) : true;
  }
  return html`
    <${Dialog} title="Edit story" submit="Save" onClose=${onClose}
      check=${check} onSubmit=${save}
      danger=${html`<${DeleteButton} label="Delete story" onDelete=${() => { send('deleteStory', { storyId }); onClose(); }} />`}>
      <${Field} label="Title">
        <input value=${title} onInput=${(e) => setTitle(e.target.value)} required maxlength="200" />
      <//>
      <${Field} label="Link to the ticket (optional)">
        <input type="url" value=${link} onInput=${(e) => setLink(e.target.value)} maxlength="1000" placeholder="https://" />
      <//>
      <${Field} label="Notes (optional)">
        <textarea rows="4" value=${notes} onInput=${(e) => setNotes(e.target.value)} maxlength="2000"></textarea>
      <//>
      <${Field} label="Estimate">
        <select value=${estimate} onChange=${(e) => setEstimate(e.target.value)}>
          <option value="">Not estimated</option>
          ${team.deck.map((c) => html`<option value=${c}>${c}</option>`)}
        </select>
      <//>
    <//>`;
}

/** One line adds one story, so a list can be pasted straight in. */
export function AddStories({ team, send }) {
  const [value, setValue] = useState('');
  const lines = value.split('\n').map((t) => t.trim()).filter(Boolean);
  const { fresh: titles, repeated } = splitDuplicates(lines, team.stories);
  const more = repeated.length - 3;
  // Checked here as well as on the server, so a refused list is never lost.
  const tooLong = titles.map((t) => splitLink(t).title).find((t) => t.length > LIMITS.title);
  const room = LIMITS.stories - team.stories.length;
  let problem = '';
  if (tooLong) problem = `Shorten "${tooLong.slice(0, 40)}…". It has ${tooLong.length} characters and the limit is ${LIMITS.title}.`;
  else if (titles.length > room) problem = `This team has room for ${room} more stories, and the list has ${titles.length}.`;
  const input = useRef();
  function add(event) {
    event.preventDefault();
    // The button is disabled once the box is empty, which would leave a keyboard user nowhere.
    // Not after a tap, as that would open the on-screen keyboard.
    const byKeyboard = event.submitter?.matches(':focus-visible');
    if (!titles.length || problem || !send('addStories', { titles })) return;
    setValue('');
    if (byKeyboard) input.current.focus();
  }
  return html`
    <form class="add" onSubmit=${add}>
      <${Field} label="Add stories" hint="One per line. A link at the start or end becomes the ticket link.">
        <textarea ref=${input} rows=${Math.min(6, Math.max(2, value.split('\n').length))} value=${value} onInput=${(e) => setValue(e.target.value)}></textarea>
      <//>
      ${repeated.length > 0 && html`<p class="skipped" role="status">Already on the list, so skipped: ${repeated.slice(0, 3).join(', ')}${more > 0 ? ` and ${more} more` : ''}</p>`}
      ${problem && html`<p class="error" role="alert">${problem}</p>`}
      <button disabled=${!titles.length || problem}>${titles.length > 1 ? `Add ${titles.length} stories` : 'Add story'}</button>
    </form>`;
}
