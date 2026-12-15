"""Deterministic HTML transforms for the login/theme and sidebar shell fixes."""
from __future__ import annotations

import re


THEME_MARKER = "login-theme-bootstrap"

THEME_BOOTSTRAP = f"""<script id=\"{THEME_MARKER}\">
(() => {{
  const allowedThemes = ['default', 'blue', 'green', 'dark', 'enterprise', 'cobalt', 'teal', 'obsidian'];
  let theme = 'default';
  try {{
    const savedTheme = localStorage.getItem('pm_device_theme_v1') || localStorage.getItem('pm_theme');
    if (savedTheme === 'auto') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default';
    else if (allowedThemes.includes(savedTheme)) theme = savedTheme;
  }} catch (_) {{}}
  document.documentElement.dataset.theme = theme;
}})();
</script>
"""

WORKSPACE_LOGIN_TOKENS = """
:root[data-theme="cobalt"] {
  --login-page-bg:#f3f6fc; --login-card-border:#d6deeb; --login-text:#172b47; --login-muted:#53657d;
  --login-label:#304a6b; --login-field-border:#b8c6dc; --login-placeholder:#53657d;
  --login-primary:#2459cc; --login-primary-hover:#1b47ae; --login-focus:rgba(36,89,204,.24);
}
:root[data-theme="teal"] {
  --login-page-bg:#f2f6f4; --login-card-border:#cbdcd5; --login-text:#193a34; --login-muted:#50665f;
  --login-label:#34574e; --login-field-border:#adc6ba; --login-placeholder:#50665f;
  --login-primary:#146c62; --login-primary-hover:#10564f; --login-focus:rgba(20,108,98,.24);
}
:root[data-theme="obsidian"] {
  color-scheme:dark; --login-page-bg:#15181e; --login-card-bg:#20242c; --login-card-border:#424b58;
  --login-text:#ecf0f5; --login-muted:#a7b2c2; --login-label:#d1d9e5; --login-field-bg:#191d24;
  --login-field-text:#ecf0f5; --login-field-border:#556170; --login-placeholder:#a7b2c2;
  --login-primary:#9ab9ff; --login-primary-hover:#b5ccff; --login-primary-text:#152239;
  --login-focus:rgba(154,185,255,.28); --login-shadow:0 16px 46px rgba(0,0,0,.28);
}
:root[data-theme="obsidian"] .btn-login { color:var(--login-primary-text); }
:root[data-theme="obsidian"] .error { color:#ffc5bc; background:#3b2427; border-color:#794951; }
"""

THEME_TOKENS = """
:root {
  color-scheme:light;
  --login-page-bg:#f6f8fb; --login-card-bg:#fff; --login-text:rgba(15,23,42,.9);
  --login-muted:#64748b; --login-label:#475569; --login-field-bg:#fff;
  --login-field-text:#0f172a; --login-field-border:rgba(15,23,42,.14);
  --login-placeholder:#a8b1c1; --login-primary:#2563eb; --login-primary-hover:#1d4ed8;
  --login-focus:rgba(37,99,235,.12); --login-card-border:rgba(15,23,42,.08);
  --login-shadow:0 18px 45px rgba(15,23,42,.08),0 2px 8px rgba(15,23,42,.04);
}
:root[data-theme="blue"] { --login-page-bg:#eef5ff; --login-primary:#1677ff; --login-primary-hover:#0958d9; --login-focus:rgba(22,119,255,.16); }
:root[data-theme="green"] { --login-page-bg:#f0f7f3; --login-primary:#168a5b; --login-primary-hover:#0f7048; --login-focus:rgba(22,138,91,.16); }
:root[data-theme="enterprise"] { --login-page-bg:#f3f6fb; --login-primary:#2856c5; --login-primary-hover:#1e429e; --login-focus:rgba(40,86,197,.22); --login-card-border:#dce3ee; --login-muted:#54647b; }
:root[data-theme="dark"] {
  color-scheme:dark; --login-page-bg:#0f1726; --login-card-bg:#172135; --login-text:#f3f6fb;
  --login-muted:#94a3b8; --login-label:#cbd5e1; --login-field-bg:#202c42;
  --login-field-text:#f8fafc; --login-field-border:rgba(255,255,255,.13);
  --login-placeholder:#7f8da3; --login-primary:#3b82f6; --login-primary-hover:#60a5fa;
  --login-focus:rgba(96,165,250,.20); --login-card-border:rgba(255,255,255,.09);
  --login-shadow:0 22px 60px rgba(0,0,0,.32),0 2px 8px rgba(0,0,0,.20);
}
""" + WORKSPACE_LOGIN_TOKENS


def patch_workspace_template(html: str) -> str:
    """Hide decorative/browser versions while retaining the About version."""
    pattern = r'(<div class="logo"[^>]*>.*?)(?:\s*<span[^>]*>v\d+\.\d+\.\d+</span>)(\s*</div>)'
    html = re.sub(pattern, r'\1\2', html, count=1, flags=re.DOTALL)
    return re.sub(r'<title>[^<]*</title>', '<title>项目管理系统</title>', html, count=1)


def patch_login_template(html: str) -> str:
    """Make the standalone login page inherit the saved application theme."""
    if THEME_MARKER in html:
        if ':root[data-theme="obsidian"]' in html:
            return html
        # Upgrade an already-patched older login when the caller supplies no source template.
        html = re.sub(r'<script id="login-theme-bootstrap">.*?</script>',
                      lambda _: THEME_BOOTSTRAP.rstrip(), html, count=1, flags=re.DOTALL)
        return html.replace('</style>', WORKSPACE_LOGIN_TOKENS + '</style>', 1)
    html = html.replace('<style>', f'<style>{THEME_TOKENS}', 1)
    replacements = {
        'background:#f6f8fb;': 'background:var(--login-page-bg);',
        'color:rgba(15,23,42,.9);': 'color:var(--login-text);',
        'background:#fff;': 'background:var(--login-card-bg);',
        'border:1px solid rgba(15,23,42,.08);': 'border:1px solid var(--login-card-border);',
        'box-shadow:0 18px 45px rgba(15,23,42,.08), 0 2px 8px rgba(15,23,42,.04);': 'box-shadow:var(--login-shadow);',
        'color:#64748b;': 'color:var(--login-muted);',
        'color:#475569;': 'color:var(--login-label);',
        'border:1px solid rgba(15,23,42,.14);': 'border:1px solid var(--login-field-border);',
        'color:#0f172a;': 'color:var(--login-field-text);',
        'color:#a8b1c1;': 'color:var(--login-placeholder);',
        'border-color:#2563eb; box-shadow:0 0 0 3px rgba(37,99,235,.12);': 'border-color:var(--login-primary); box-shadow:0 0 0 3px var(--login-focus);',
        'background:#2563eb;': 'background:var(--login-primary);',
        'background:#1d4ed8;': 'background:var(--login-primary-hover);',
    }
    for old, new in replacements.items():
        html = html.replace(old, new)
    html = html.replace(
        'background:var(--login-card-bg);\n  color:var(--login-field-text);',
        'background:var(--login-field-bg);\n  color:var(--login-field-text);',
    )
    return html.replace('<style>', THEME_BOOTSTRAP + '<style>', 1)


def _bump_asset_cache_versions(html: str, baseline_html: str = '') -> str:
    pattern = r'(/static/(?:app\.js|style\.css)\?v=)(\d+)'
    baseline_versions = {match.group(1): int(match.group(2)) for match in re.finditer(pattern, baseline_html)}
    return re.sub(
        pattern,
        lambda match: f"{match.group(1)}{max(int(match.group(2)), baseline_versions.get(match.group(1), 0)) + 1}",
        html,
    )


def prepare_release_templates(
    workspace_html: str,
    login_html: str,
    release_version: str,
    *,
    workspace_source: str | None = None,
    login_source: str | None = None,
) -> tuple[str, str]:
    """Use reviewed templates when supplied, retaining monotonic runtime asset keys."""
    if not re.fullmatch(r'v\d+\.\d+\.\d+', release_version):
        raise ValueError('release_version must use vMAJOR.MINOR.PATCH')
    workspace = patch_workspace_template(workspace_html if workspace_source is None else workspace_source)
    workspace = _bump_asset_cache_versions(workspace, workspace_html)
    login = re.sub(r'<title>[^<]*</title>', '<title>项目管理系统 - 登录</title>', login_html if login_source is None else login_source, count=1)
    return workspace, patch_login_template(login)
