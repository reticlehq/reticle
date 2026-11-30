/**
 * "No package.json found here" is the wrong answer to a Python project.
 *
 * It reads as a wrong-directory error, so the reader goes looking for a directory — which is what an
 * agent on a Streamlit app did, before hunting for a standalone browser bundle to inject by hand.
 * Neither search could have succeeded: the SDK has to be imported by the app's own JS build, and
 * there was no JS build.
 */

import { describe, expect, it } from 'vitest';
import {
  detectNonJsEcosystem,
  detectStreamlitProject,
  NoPackageJsonCase,
  noPackageJsonAnswer,
  noPackageJsonMessage,
  streamlitSetupMessage,
} from './non-js-project.js';

const withFiles =
  (...files: string[]) =>
  (file: string): boolean =>
    files.includes(file);

describe('ecosystem detection', () => {
  it('recognises the common Python markers', () => {
    for (const marker of ['requirements.txt', 'pyproject.toml', 'Pipfile', 'setup.py']) {
      expect(detectNonJsEcosystem(withFiles(marker)), marker).toBe('Python');
    }
  });

  it('names Django specifically, since manage.py is unambiguous', () => {
    expect(detectNonJsEcosystem(withFiles('manage.py'))).toBe('Python (Django)');
  });

  it('recognises the other ecosystems an agent is likely to meet', () => {
    expect(detectNonJsEcosystem(withFiles('Gemfile'))).toBe('Ruby');
    expect(detectNonJsEcosystem(withFiles('go.mod'))).toBe('Go');
    expect(detectNonJsEcosystem(withFiles('composer.json'))).toBe('PHP');
  });

  // Agent feedback: `reticle init` stopped on an ASP.NET Core MVC app with "No package.json found
  // here", though the plain-page path (the script tag) needs no package.json, and the agent wired
  // the snippet by hand. A .NET project names itself by a file whose name is its own.
  it('recognises a .NET project by its project file, its solution or its startup files', () => {
    expect(detectNonJsEcosystem(withFiles(), ['Shop.csproj'])).toBe('.NET');
    expect(detectNonJsEcosystem(withFiles(), ['Shop.sln'])).toBe('.NET');
    expect(detectNonJsEcosystem(withFiles(), ['Shop.fsproj'])).toBe('.NET');
    expect(detectNonJsEcosystem(withFiles('Program.cs'))).toBe('.NET');
    expect(detectNonJsEcosystem(withFiles('appsettings.json'))).toBe('.NET');
  });

  it('gives a .NET project the script-tag way in, not the wrong-directory answer', () => {
    const answer = noPackageJsonAnswer(withFiles(), ['Shop.csproj', 'Program.cs']);
    expect(answer.kind).toBe(NoPackageJsonCase.NON_JS);
    expect(answer.message).toContain('.NET');
  });

  it('says nothing when nothing says', () => {
    expect(detectNonJsEcosystem(withFiles('README.md'))).toBeUndefined();
  });
});

describe('Streamlit detection', () => {
  const detector = (files: Record<string, string>): boolean =>
    detectStreamlitProject((file) => files[file] ?? null, Object.keys(files));

  it('recognises dependency declarations and direct imports', () => {
    expect(detector({ 'requirements.txt': 'streamlit==1.49.1\n' })).toBe(true);
    expect(detector({ 'pyproject.toml': 'dependencies = ["streamlit>=1.40"]\n' })).toBe(true);
    expect(detector({ 'dashboard.py': 'import streamlit as st\n' })).toBe(true);
  });

  it('does not confuse a similarly named package or prose with a Streamlit app', () => {
    expect(detector({ 'requirements.txt': 'streamlit-option-menu\n' })).toBe(false);
    expect(detector({ 'README.md': 'Run this Streamlit example.' })).toBe(false);
  });

  it('explains why the generic template advice does not apply', () => {
    expect(streamlitSetupMessage()).toMatch(/no served template/i);
    expect(streamlitSetupMessage()).toContain('st.html');
    expect(streamlitSetupMessage()).toMatch(/app document/i);
  });
});

describe('the message', () => {
  it('keeps the directory advice when the project could plausibly be JS', () => {
    const message = noPackageJsonMessage(withFiles('README.md'));
    expect(message).toContain("Run `reticle init` from your app's directory");
  });

  it('names the ecosystem and gives it a way in, rather than a reason it cannot come', () => {
    // This used to explain, correctly and uselessly, that a server-rendered app has no JavaScript
    // build to import the SDK from. Every reader acted on it as a refusal. The SDK loads from a URL
    // in a plain page, so the honest answer is a snippet, not an explanation.
    const message = noPackageJsonMessage(withFiles('pyproject.toml'));
    expect(message).toContain('Python');
    expect(message).toMatch(/script-tag|no build step/i);
  });

  it('does not send a Python developer looking for a directory that cannot help', () => {
    const message = noPackageJsonMessage(withFiles('requirements.txt'));
    expect(message).not.toMatch(/Run `reticle init` from your app's directory/);
  });

  it('does not read as a refusal', () => {
    const message = noPackageJsonMessage(withFiles('requirements.txt'));
    expect(message).toMatch(/not a blocker/i);
  });

  it('treats a lone index.html as a static page, not a wrong directory', () => {
    const message = noPackageJsonMessage(withFiles('index.html'));
    expect(message).not.toContain('No package.json found here');
    expect(message).toMatch(/static page/i);
    expect(message).toMatch(/snippet below/);
    expect(message).toMatch(/before publishing/);
  });

  it('treats any top-level HTML file as a static page', () => {
    const message = noPackageJsonMessage(withFiles(), ['about.html']);
    expect(message).not.toContain('No package.json found here');
    expect(message).toMatch(/static page/i);
  });

  it('keeps the directory advice for an empty directory', () => {
    const message = noPackageJsonMessage(withFiles(), []);
    expect(message).toBe(
      'No package.json found here, and no app directory beneath it either. Run `reticle init` from ' +
        "your app's directory, or from a repo root that contains it.",
    );
  });

  it('still points at a JS front end, because plenty of Python apps have one', () => {
    const message = noPackageJsonMessage(withFiles('manage.py'));
    expect(message).toContain('--app');
    expect(message).toMatch(/frontend/);
  });
});

describe('which case it picked', () => {
  // `init` writes nothing on the wrong-directory case, so the case and the message have to come from
  // the same decision. These pin each case to the message that goes with it.
  it.each([
    ['an empty directory', withFiles(), [], NoPackageJsonCase.WRONG_DIRECTORY],
    ['a lone index.html', withFiles('index.html'), [], NoPackageJsonCase.STATIC_PAGE],
    ['a top-level HTML file', withFiles(), ['about.html'], NoPackageJsonCase.STATIC_PAGE],
    ['a pubspec', withFiles('pubspec.yaml'), [], NoPackageJsonCase.FLUTTER],
    ['a Python project', withFiles('requirements.txt'), [], NoPackageJsonCase.NON_JS],
  ])('answers %s with its own case', (_name, exists, rootFiles, kind) => {
    const answer = noPackageJsonAnswer(exists, rootFiles);
    expect(answer.kind).toBe(kind);
    expect(answer.message).toBe(noPackageJsonMessage(exists, rootFiles));
  });
});

describe('a static page', () => {
  // #1544: the message only said "add the snippet to the page", the file the user hands over.
  it('offers the lease route first, which changes no file', () => {
    const message = noPackageJsonMessage(withFiles(), ['about.html']);
    expect(message).toContain('reticle_lease { action: "acquire", url }');
    expect(message.indexOf('reticle_lease')).toBeLessThan(message.indexOf('snippet'));
  });
});

describe('Flutter, which cannot be helped by any directory', () => {
  it('is recognised by its pubspec', () => {
    expect(detectNonJsEcosystem(withFiles('pubspec.yaml'))).toBe('Flutter');
  });

  it('names the reason Reticle can never instrument it, rather than blaming the manifest', () => {
    const message = noPackageJsonMessage(withFiles('pubspec.yaml'));
    expect(message).toContain('Flutter');
    expect(message).toMatch(/canvas/);
    expect(message).not.toContain('No package.json found here');
  });

  it('does not send a Flutter developer looking for a front end that would not help', () => {
    // Every other ecosystem gets the `--app <dir>` hint, because a Django app with a `frontend/`
    // is an ordinary Reticle install. A Flutter web build has no DOM at any path, so the hint is
    // a wild goose chase rather than a lead.
    expect(noPackageJsonMessage(withFiles('pubspec.yaml'))).not.toContain('--app');
  });
});
