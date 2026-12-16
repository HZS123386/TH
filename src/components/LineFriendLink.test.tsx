import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { track, trackReport } from '../campaign';
import { LineFriendLink } from './LineFriendLink';

vi.mock('../campaign', () => ({ track: vi.fn(), trackReport: vi.fn() }));

const fateFriend = 'https://line.me/R/ti/p/TrGGcMWmuV';
const assign = vi.fn();
beforeEach(() => vi.stubGlobal('window', { location: { assign } }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function tap(page: 'preview_report' | 'full_report', reportId?: string, ctrlKey = false) {
  const link = LineFriendLink({ page, reportId, className: 'button', children: 'LINE' });
  expect(link.props.href).toBe(fateFriend);
  const preventDefault = vi.fn();
  link.props.onClick({ button: 0, ctrlKey, preventDefault });
  return preventDefault;
}

it.each(['preview_report', 'full_report'] as const)('opens the same FATE friend before tracking on %s', page => {
  expect(tap(page, 'report-1')).toHaveBeenCalledOnce();
  expect(assign).toHaveBeenCalledExactlyOnceWith(fateFriend);
  expect(assign).toHaveBeenCalledBefore(vi.mocked(track));
  expect(track).toHaveBeenCalledExactlyOnceWith(page, 'click_line');
  expect(trackReport).toHaveBeenCalledExactlyOnceWith('report-1', 'line_contact');
});

it('does not count the unpaid exit offer as a report claim', () => {
  tap('preview_report');
  expect(assign).toHaveBeenCalledExactlyOnceWith(fateFriend);
  expect(track).toHaveBeenCalledExactlyOnceWith('preview_report', 'click_line');
  expect(trackReport).not.toHaveBeenCalled();
});

it('leaves the native link usable when a WebView refuses navigation or tracking', () => {
  assign.mockImplementationOnce(() => { throw Error('Navigation blocked'); });
  vi.mocked(track).mockImplementationOnce(() => { throw Error('Storage blocked'); });
  expect(tap('full_report', 'report-1')).not.toHaveBeenCalled();
});

it('preserves browser shortcuts for opening a link in another tab', () => {
  expect(tap('full_report', 'report-1', true)).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
});
