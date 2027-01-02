import { describe, expect, it } from 'vitest';
import { appControlsOf } from './app-controls.js';

const snapshot = (route: string, tree: string) => ({
  id: route,
  name: 'reticle_snapshot',
  args: {},
  result: { tree, status: { route } },
  isError: false,
});

/** The merchant dashboard's plans never listed its Refund buttons, so no journey refunded. */
describe('the app map a drive leaves', () => {
  it('holds the controls of every page a lane looked at, once each', () => {
    const map = appControlsOf(
      [
        snapshot(
          '/?__reticle_session=lease-1#/transactions',
          [
            '- button "Refund" (ref=e12)',
            '- button "Refund" (ref=e19)',
            '- textbox "Search transactions" (ref=e3) [value="a"]',
          ].join('\n'),
        ),
      ],
      {
        id: 'crawl',
        name: 'reticle_crawl',
        args: {},
        result: { visited: ['- link "Home"'] },
        isError: false,
      },
    );
    expect(map.appControls).toEqual([
      '/#/transactions: button "Refund"',
      '/#/transactions: textbox "Search transactions"',
      '- link "Home"',
    ]);
  });

  it('holds a native select once, with the number of its options', () => {
    const tree = [
      '- combobox "Country" (ref=e1) [native-select]',
      '  - option "Norway" (ref=e2)',
      '  - option "Japan" (ref=e3)',
    ].join('\n');
    expect(appControlsOf([snapshot('/signup', tree)], undefined).appControls).toEqual([
      '/signup: combobox "Country" (2 options)',
    ]);
  });

  it('is absent when nothing was seen', () => {
    expect(appControlsOf([], undefined)).toEqual({});
  });
});
