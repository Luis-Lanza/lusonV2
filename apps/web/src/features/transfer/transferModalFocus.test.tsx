import { StrictMode, useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi, type Mock } from 'vitest';
import { useTransferModalFocus, type TransferModalFocusRequest } from './transferModalFocus';

afterEach(() => vi.unstubAllGlobals());

// The harness of the hook: it stays at module level because the test mounts it under StrictMode and
// rerenders it with the same state, so the open modal keeps its own React state while the test
// changes what the hook is bound to.
interface FocusHarnessState {
  id: string;
  fence: string;
  allowed: boolean;
  scope: object;
  requestMode: 'snapshot' | 'live';
  restore: Mock<(request: TransferModalFocusRequest) => void>;
  saved: (() => void) | null;
}
function Harness({ state }: { state: FocusHarnessState }) {
  const [active, setActive] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const focus = useTransferModalFocus({ active, id: state.id, fence: state.fence,
    current: () => state.allowed, binding: { scope: state.scope, restore: state.restore } });
  return <>
    <button type="button" ref={trigger} onClick={() => { focus.begin(); setActive(true); }}>Abrir</button>
    {active && <button type="button" onClick={() => {
      const request = { id: state.id, fence: state.fence, trigger: trigger.current! };
      state.saved = () => { focus.queue(state.requestMode === 'snapshot' ? request : { ...request, id: state.id, fence: state.fence }); setActive(false); };
    }}>Retener cierre</button>}
    <button type="button" onClick={() => setActive(false)}>Ocultar automáticamente</button>
  </>;
}

it.each((['unchanged', 'identity', 'scope', 'fence', 'authority', 'reopen', 'unmount', 'commit'] as const).flatMap(mode =>
  (['snapshot', 'live'] as const).map(requestMode => ({ mode, requestMode }))))(
  'consumes only a current explicit close with reused DOM under StrictMode: $mode/$requestMode', async ({ mode, requestMode }) => {
    const state: FocusHarnessState = { id: 'A', fence: 'fence-A', allowed: true, scope: {}, requestMode,
      saved: null, restore: vi.fn((request: TransferModalFocusRequest) => request.trigger.focus()) };
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const originalRestore = state.restore;
    const element = () => <StrictMode><Harness state={state} /></StrictMode>;
    const view = render(element());
    const trigger = screen.getByRole('button', { name: 'Abrir' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Retener cierre' }));
    const restoration = vi.spyOn(trigger, 'focus');
    if (mode === 'reopen') { fireEvent.click(screen.getByRole('button', { name: 'Ocultar automáticamente' })); fireEvent.click(trigger); }
    if (mode === 'scope') state.scope = {};
    if (mode === 'identity') state.id = 'B';
    if (mode === 'authority') state.allowed = false;
    if (mode === 'fence') state.fence = 'fence-B';
    state.restore = vi.fn((request: TransferModalFocusRequest) => {
      expect(screen.queryByRole('button', { name: 'Retener cierre' })).not.toBeInTheDocument();
      request.trigger.focus();
    });
    if (mode === 'unmount') view.unmount();
    else if (mode !== 'commit') view.rerender(element());
    await act(async () => { state.saved!(); if (mode === 'commit') { state.id = 'B'; view.rerender(element()); } });
    if (mode !== 'unmount') view.rerender(element());
    if (mode !== 'unmount') expect(screen.getByRole('button', { name: 'Abrir' })).toBe(trigger);
    expect(restoration).toHaveBeenCalledTimes(mode === 'unchanged' ? 1 : 0);
    expect(state.restore).toHaveBeenCalledTimes(mode === 'unchanged' ? 1 : 0);
    expect(originalRestore).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    restoration.mockRestore();
    view.unmount();
  },
);
