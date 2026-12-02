"use client";
// Every action form on the site. Submitting sends the form through runAction (a
// plain fetch, not a React transition), so nothing else on the page or in the
// navigation waits for it: only the clicked button shows a spinner. When the
// action finishes, its redirect is followed only if the person is still on the
// page they submitted from; if they moved on, they are not pulled back.
import { useRouter } from "next/navigation";
import { createContext, useContext, useRef, useState } from "react";
import { currentHref, runAction, type ActionName } from "@/lib/client/run-action";
import { ProgressBar, Spinner } from "./Progress";

interface FormState {
  pending: boolean;
  /** The submit button that was clicked, so only it shows the spinner. */
  submitter: HTMLElement | null;
}

const FormContext = createContext<FormState | null>(null);

/** Pending state of the enclosing <Form> (null outside one). */
export function useFormPending(): FormState | null {
  return useContext(FormContext);
}

type Props = Omit<React.FormHTMLAttributes<HTMLFormElement>, "action" | "onSubmit"> & {
  action: ActionName;
  /** Called with the action's return value (for actions that return data instead of redirecting). */
  onDone?: (result: unknown) => void;
};

export function Form({ action, onDone, children, ...rest }: Props) {
  const router = useRouter();
  const [state, setState] = useState<FormState>({ pending: false, submitter: null });
  const [error, setError] = useState<string | null>(null);
  // True while this form's action runs and it has other buttons or boxes that are paused meanwhile.
  const [pausedOthers, setPausedOthers] = useState(false);
  const busy = useRef(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current) return; // one submission per form at a time; other forms are unaffected
    const form = e.currentTarget;
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
    const data = new FormData(form, submitter && "form" in submitter ? (submitter as HTMLButtonElement) : undefined);
    const from = currentHref();
    busy.current = true;
    setError(null);
    setState({ pending: true, submitter });
    // Buttons that are not <Submit> still show a spinner and cannot be pressed twice.
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(`button[type=submit]`)).filter((b) => b.form === form && !b.disabled);
    buttons.forEach((b) => (b.disabled = true));
    const fields = Array.from(form.elements).filter((el) => el instanceof HTMLElement && el.matches("textarea, select, input:not([type=hidden])") && !(el as HTMLInputElement).disabled);
    setPausedOthers(buttons.some((b) => b !== submitter) || fields.length > 0);
    submitter?.setAttribute("data-loading", "");
    form.setAttribute("aria-busy", "true");
    try {
      const r = await runAction(action, data);
      if (r.error) setError(r.error);
      else if (onDone) onDone(r.result);
      if (r.location && currentHref() === from) router.push(r.location, { scroll: !r.location.includes("#") });
      else if (!r.error && currentHref() === from) router.refresh();
    } finally {
      busy.current = false;
      buttons.forEach((b) => (b.disabled = false));
      submitter?.removeAttribute("data-loading");
      form.removeAttribute("aria-busy");
      setState({ pending: false, submitter: null });
      setPausedOthers(false);
    }
  }

  return (
    <FormContext.Provider value={state}>
      <form {...rest} onSubmit={onSubmit}>
        {children}
        {state.pending && pausedOthers && (
          <div className="form-wait" role="status" aria-live="polite">
            <Spinner />
            <div className="grow">
              <strong>Working on it…</strong> The other buttons in this section are paused until it finishes.
              <ProgressBar label="Working" />
            </div>
          </div>
        )}
        {error && <div className="alert error small form-error" role="alert">{error}</div>}
      </form>
    </FormContext.Provider>
  );
}
