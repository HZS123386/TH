"""Apply the small admin extension without replacing sibling projects' releases."""
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
VIEWS = """const lotViews = {
  overview: ['数据看板', '查看黄大仙灵签的访问、出签、支付和完整解签表现。'],
  funnel: ['转化漏斗', '追踪从抽签、点击支付到报告生成的每一步。'],
  fortunes: ['百签分析', '对比百支灵签、签级和提问主题的分布与付费表现。'],
  orders: ['订单与支付', '查看 TrueMoney 订单状态和泰铢实收。'],
  reports: ['解签报告', '查看已支付订单的报告生成、重试和失败情况。'],
  line: ['LINE 转化', '查看未付款返回后，邀请展示、二维码加载与添加好友点击。'],
  sources: ['来源与按钮', '对比渠道、设备环境和页面上的操作。'],
};
let disposeLots;
function clearLots() {
  disposeLots?.();
  disposeLots = null;
}
"""
LOAD = """    if (state.project === 'lots') {
      const session = state.session;
      document.querySelector('[data-project-menu="lots"]')?.scrollIntoView({block:'nearest'});
      if (!document.getElementById('lot-styles')) {
        const sheet = document.createElement('link');
        sheet.id = 'lot-styles';
        sheet.rel = 'stylesheet';
        sheet.href = '/admin/lots.css';
        document.head.appendChild(sheet);
      }
      const {mount} = await import('/admin/lots.js');
      if (revision !== state.revision || state.session !== session) return;
      $('#content').replaceChildren();
      $('#environment').textContent = '生产环境';
      $('#database-name').textContent = 'fateastra.top · 只读';
      $('#updated-at').textContent = '';
      disposeLots = mount($('#content'), {
        view, api,
        updated(time) {
          if (revision === state.revision) $('#updated-at').textContent = '更新于 ' + time;
        },
        expired() {
          if (state.session === session) showLogin();
        },
      });
      return;
    }
"""


def once(text, before, after):
    if text.count(before) != 1:
        raise ValueError('Check FATE admin integration point: ' + before[:85])
    return text.replace(before, after, 1)


def backend(text):
    if 'router.include_router(lot_admin.routes(service))' in text:
        return text
    text = once(text, 'from h5_admin.tarot_stats import ', 'from h5_admin import lot_admin\nfrom h5_admin.tarot_stats import ')
    marker = '    def session_projects(request, current):\n        projects = {}'
    text = once(text, marker, marker + '\n        if lot_admin.allowed(request, current):\n            projects["lots_project"] = True')
    marker = '    router.include_router(admin_data_router(service, service))'
    text = once(text, marker, '    router.include_router(lot_admin.routes(service))\n' + marker)
    return once(text, 'if asset not in {"admin.js", "admin.css"}:',
                'if asset not in {"admin.js", "admin.css", "lots.js", "lots.css"}:')


def frontend(text):
    if 'const lotViews = {' in text:
        begin = text.index("    if (state.project === 'lots') {\n      const session = state.session;")
        end = text.index("    if (state.session.role === 'admin' && (view === 'overview' || refresh", begin)
        return text[:begin] + LOAD + text[end:]
    head = 'const projects = {'
    text = once(text, head, VIEWS + head)
    end = text.index('\n};', text.index(head))
    text = text[:end] + "\n  lots: { name: '抽签', views: Object.keys(lotViews) }," + text[end:]
    text = once(text, 'const [title] = views[view];', "const [title] = (project === 'lots' ? lotViews : views)[view];")
    text = once(text, '${icon(view)}<span class="nav-text">',
                """${icon(project === 'lots' ? ({funnel: 'visit-funnel', line: 'line-contacts', fortunes: 'reports'}[view] || view) : view)}<span class="nav-text">""")
    text = once(text, ".filter((id) => state.session[id + '_project'])",
                ".filter((id) => state.session[id + '_project'] && (id !== 'lots' || state.session.role === 'admin'))")
    text = once(text, "!state.session[project + '_project']))",
                "!state.session[project + '_project'] || (project === 'lots' && state.session.role !== 'admin')))")
    text = once(text, 'if (!Object.hasOwn(views, view))', "if (!Object.hasOwn(project === 'lots' ? lotViews : views, view))")
    text = once(text, '    : views[view];', "    : (state.project === 'lots' ? lotViews : views)[view];")
    text = once(text, "$('#days').hidden = view ===", "$('#days').hidden = state.project === 'lots' || view ===")
    text = once(text, 'function showLogin() {', 'function showLogin() {\n  clearLots();')
    text = once(text, "    $('#content').replaceChildren();", "    clearLots();\n    $('#content').replaceChildren();")
    marker = """  $('#content').innerHTML = '<div class="loading">正在读取业务数据…</div>';
  try {
"""
    return once(text, marker, '  clearLots();\n' + marker + LOAD)


def apply(target, bundle):
    changes = {}
    for name, edit in [('service.py', backend), ('web/admin.js', frontend)]:
        path = target / name
        original = path.read_bytes()
        newline = '\r\n' if b'\r\n' in original else '\n'
        source = original.decode().replace('\r\n', '\n')
        result = edit(source)
        if edit(result) != result:
            raise RuntimeError('Integration was not idempotent')
        if source != result:
            changes[path] = result.replace('\n', newline).encode()
    for name in ('lots.js', 'lots.css'):
        changes[target / 'web' / name] = (bundle / name).read_bytes()
    changes[target / 'lot_admin.py'] = (HERE / 'lot_admin.py').read_bytes()
    for path, output in changes.items():
        if not path.exists() or path.read_bytes() != output:
            path.write_bytes(output)


if __name__ == '__main__':
    site = HERE.parents[1]
    main = site.parent.parent if (site.parent.parent / 'TH').is_dir() else site.parent / 'FATE'
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else main / 'TH' / 'h5_admin'
    apply(folder, site / 'dist-admin')
