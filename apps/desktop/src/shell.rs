//! The signed-in window: the sidebar, the page, and the open panel. The sidebar follows the web
//! client's (`SidebarContent` in `Workspace.ts`): the workspace switcher at the top, the agents
//! in the middle, and the pages and the account at the bottom.

use rune::{El, ScrollSpec, Tx, col, el, icon, oklch, oklcha, row, text};
use rune_kit::{Kit, Menu, MenuItem, Placement};

use crate::session::{
    Page, Panel, Session, active, open_page, open_panel, select_workspace, show_agent,
};
use crate::{
    State, agent_form, auth, chat, connectors, icons, memory, prompt, routines, skills, tasks, ui,
    workspace_form,
};

const WORKSPACE_MENU: &str = "menu-workspace";
const ACCOUNT_MENU: &str = "menu-account";

pub fn view(k: &Kit, session: &Session, layer: &mut Vec<El>) -> El {
    let page = match session.page {
        Page::Chat => chat::view(k, session),
        Page::Tasks => tasks::view(k, session, layer),
        Page::Memory => memory::view(k, session, layer),
    };
    let mut main = col().key("main").grow(1.0).shrink().min_w(0.0).h_full();
    if let Some(message) = &session.notice {
        main = main.child(ui::notice(k, message));
    }
    main = main.child(page);

    let mut sidebar_kit = k.clone();
    // Match the web sidebar's canvas, selected rows, and green indicators.
    let (canvas, accent, signal) = if k.dark {
        (
            oklch(0.142, 0.005, 265.0),
            k.c.white.alpha(0.06),
            oklch(0.89, 0.18, 128.0),
        )
    } else {
        (
            oklch(0.965, 0.004, 260.0),
            oklcha(0.18, 0.01, 260.0, 0.06),
            oklch(0.6, 0.17, 135.0),
        )
    };
    sidebar_kit.c.bg_deep = canvas;
    sidebar_kit.c.layer_02 = accent;
    sidebar_kit.c.hover = accent;
    sidebar_kit.c.bg_accent = signal;
    sidebar_kit.c.icon_accent = signal;
    let sidebar = sidebar(&sidebar_kit, session, layer);

    match &session.panel {
        None => {}
        Some(Panel::Agent(form)) => agent_form::view(k, session, form, layer),
        Some(Panel::Skills(panel)) => skills::view(k, session, panel, layer),
        Some(Panel::Routines(panel)) => routines::view(k, session, panel, layer),
        Some(Panel::Prompt) => prompt::view(k, session, layer),
        Some(Panel::Connectors(panel)) => connectors::view(k, session, panel, layer),
        Some(Panel::Workspace(form)) => workspace_form::view(k, session, form, layer),
    }

    row()
        .w_full()
        .h_full()
        .fill(k.c.bg_base)
        .child(sidebar)
        .child(main)
}

fn toggle_menu(s: &mut State, key: &str) {
    if let Some(session) = active(s) {
        session.select = if session.select.as_deref() == Some(key) {
            None
        } else {
            Some(key.to_owned())
        };
    }
}

fn close_menu(s: &mut State) {
    if let Some(session) = active(s) {
        session.select = None;
    }
}

/// A sidebar button: a rounded row that highlights on hover and, when `current`, stays
/// highlighted with a short accent bar at its leading edge, like a selected channel.
fn sidebar_button(k: &Kit, key: String, label: &str, height: f32, current: bool) -> El {
    let mut b = row()
        .key(key)
        .role("button")
        .focusable(true)
        .focus_ring(2.0, 0.0, k.c.icon_accent)
        .label(label.to_owned())
        .w_full()
        .h(height)
        .px(10.0)
        .gap(10.0)
        .center_y()
        .radius(k.radius.md);
    if current {
        b = b.fill(k.c.layer_02).child(
            el().key("current")
                .w(3.0)
                .h(14.0)
                .radius(1.5)
                .fill(k.c.icon_accent)
                .absolute(0.0, (height - 14.0) / 2.0),
        );
    }
    k.interactive(b)
}

fn glyph(k: &Kit, i: &'static rune::Icon, current: bool) -> El {
    icon(i, 16.0).color(if current {
        k.c.icon_base
    } else {
        k.c.icon_muted
    })
}

fn label(k: &Kit, label: &str, current: bool) -> El {
    text(label.to_owned())
        .font(k.ty.ui)
        .color(if current {
            k.c.text_base
        } else {
            k.c.text_muted
        })
        .truncate()
        .grow(1.0)
        .shrink()
}

fn initials(name: &str) -> String {
    name.split(|c: char| c.is_whitespace() || "@._-".contains(c))
        .filter(|w| !w.is_empty())
        .take(2)
        .filter_map(|w| w.chars().next())
        .flat_map(char::to_uppercase)
        .collect()
}

fn workspace_switcher(k: &Kit, session: &Session, layer: &mut Vec<El>) -> El {
    let open = session.select.as_deref() == Some(WORKSPACE_MENU);
    let badge = row()
        .size(28.0, 28.0)
        .center()
        .radius(k.radius.md)
        .fill(k.c.bg_accent)
        .child(icon(&icons::BOT, 16.0).color(if k.dark {
            oklch(0.2, 0.05, 130.0)
        } else {
            k.c.white
        }));
    let trigger = k
        .interactive(
            row()
                .key("workspace-switcher")
                .role("button")
                .focusable(true)
                .focus_ring(2.0, 0.0, k.c.icon_accent)
                .label(format!(
                    "Workspace: {}. Switch workspace",
                    session.workspace_name()
                ))
                .w_full()
                .h(44.0)
                .px(8.0)
                .gap(10.0)
                .center_y()
                .radius(k.radius.md)
                .child(badge)
                .child(
                    col()
                        .grow(1.0)
                        .shrink()
                        .child(
                            text(session.workspace_name().to_owned())
                                .font(k.ty.ui_medium)
                                .color(k.c.text_base)
                                .truncate(),
                        )
                        .child(text("pibot").font(k.ty.small.mono()).color(k.c.text_faint)),
                )
                .child(icon(&icons::CHEVRONS_UP_DOWN, 16.0).color(k.c.icon_faint)),
        )
        .on_press(|s: &mut State| toggle_menu(s, WORKSPACE_MENU));

    let mut menu = Menu::new(WORKSPACE_MENU)
        .label("Workspaces")
        .group_label("Workspaces")
        .trigger(trigger)
        .open(open)
        .placement(Placement::BottomStart)
        .min_width(240.0)
        .on_close(close_menu);
    for workspace in &session.workspaces {
        let id = workspace.id.clone();
        menu = menu.item(
            MenuItem::new(workspace.name.clone())
                .key(format!("workspace-{}", workspace.id))
                .checked(workspace.id == session.workspace)
                .on_select(move |s: &mut State| {
                    close_menu(s);
                    let current = active(s).is_some_and(|session| session.workspace == id);
                    if !current {
                        select_workspace(s, id.clone());
                    }
                }),
        );
    }
    menu.separator()
        .item(
            MenuItem::new("New workspace")
                .key("workspace-new")
                .icon(&icons::PLUS)
                .on_select(|s: &mut State| {
                    close_menu(s);
                    workspace_form::open(s, None);
                }),
        )
        .item(
            MenuItem::new("Rename or remove…")
                .key("workspace-settings")
                .icon(&icons::SETTINGS)
                .on_select(|s: &mut State| {
                    close_menu(s);
                    let current = active(s).map(|session| session.workspace.clone());
                    workspace_form::open(s, current);
                }),
        )
        .build(k, layer)
        .w_full()
}

fn agents_section(k: &Kit, session: &Session) -> El {
    let add = k
        .interactive(
            row()
                .key("agent-new")
                .role("button")
                .focusable(true)
                .focus_ring(2.0, 0.0, k.c.icon_accent)
                .label("New agent")
                .size(24.0, 24.0)
                .center()
                .radius(k.radius.sm)
                .child(icon(&icons::PLUS, 16.0).color(k.c.icon_muted)),
        )
        .on_press(agent_form::open_create);
    let heading = row()
        .w_full()
        .h(32.0)
        .px(10.0)
        .gap(8.0)
        .center_y()
        .child(text("AGENTS").font(k.ty.small.mono()).color(k.c.text_faint))
        .child(
            text(session.agents.len().to_string())
                .font(k.ty.small.mono())
                .color(k.c.text_faint)
                .grow(1.0),
        )
        .child(add);

    let mut list = col().w_full().gap(2.0);
    for agent in &session.agents {
        let id = agent.id;
        let current = session.page == Page::Chat && session.chat.agent == Some(id);
        let mut item = sidebar_button(k, format!("agent-{id}"), &agent.name, 36.0, current)
            .child(glyph(
                k,
                icons::agent(agent.icon.as_deref().unwrap_or(if agent.is_chief() {
                    "briefcase"
                } else {
                    "bot"
                }))
                .unwrap_or(&icons::BOT),
                current,
            ))
            .child(label(k, &agent.name, current));
        if !agent.description.is_empty() {
            item = item.help(agent.description.clone());
        }
        let status = if agent.working {
            Some("Working")
        } else if !current
            && session
                .seen
                .get(&id)
                .is_some_and(|seen| agent.last_entry_id > *seen)
        {
            Some("New reply")
        } else {
            None
        };
        if let Some(status) = status {
            let dot = el().size(6.0, 6.0).radius(3.0);
            let dot = if agent.working {
                dot.border(1.0, k.c.icon_accent)
            } else {
                dot.fill(k.c.icon_accent)
            };
            item = item
                .label(format!("{}, {status}", agent.name))
                .child(row().size(16.0, 16.0).center().child(dot));
        }
        list = list.child(item.on_press(move |s: &mut State| show_agent(s, id)));
    }
    if session.agents.is_empty() {
        for i in 0..3 {
            list = list.child(
                row()
                    .key(format!("placeholder-{i}"))
                    .h(36.0)
                    .px(10.0)
                    .gap(10.0)
                    .center_y()
                    .child(el().size(16.0, 16.0).radius(k.radius.xs).fill(k.c.layer_02))
                    .child(
                        el().w(80.0 + 30.0 * i as f32)
                            .h(12.0)
                            .radius(k.radius.xs)
                            .fill(k.c.layer_02),
                    ),
            );
        }
    }
    col().w_full().px(8.0).pb(8.0).child(heading).child(list)
}

fn page_link(
    k: &Kit,
    key: &str,
    name: &str,
    i: &'static rune::Icon,
    current: bool,
    f: impl Fn(&mut State, &mut Tx) + 'static,
) -> El {
    sidebar_button(k, key.to_owned(), name, 32.0, current)
        .child(glyph(k, i, current))
        .child(label(k, name, current))
        .on_press_tx(f)
}

fn account(k: &Kit, session: &Session, layer: &mut Vec<El>) -> El {
    let open = session.select.as_deref() == Some(ACCOUNT_MENU);
    let initials = initials(&session.person);
    let avatar_content =
        if initials.is_empty() || (session.email.is_none() && session.person == "Signed in") {
            glyph(k, &icons::USER, true)
        } else {
            text(initials).font(k.ty.small.mono()).color(k.c.text_base)
        };
    let avatar = row()
        .size(28.0, 28.0)
        .center()
        .radius(14.0)
        .border(1.0, k.c.border_base)
        .fill(k.c.layer_02)
        .child(avatar_content);
    let mut who = col().grow(1.0).shrink().child(
        text(session.person.clone())
            .font(k.ty.ui_medium)
            .color(k.c.text_base)
            .truncate(),
    );
    if let Some(email) = session.email.as_ref().filter(|e| **e != session.person) {
        who = who.child(
            text(email.clone())
                .font(k.ty.small.mono())
                .color(k.c.text_faint)
                .truncate(),
        );
    }
    let trigger = k
        .interactive(
            row()
                .key("account")
                .role("button")
                .focusable(true)
                .focus_ring(2.0, 0.0, k.c.icon_accent)
                .label(format!("Account: {}", session.person))
                .w_full()
                .h(48.0)
                .px(8.0)
                .gap(10.0)
                .center_y()
                .radius(k.radius.md)
                .child(avatar)
                .child(who)
                .child(icon(&icons::CHEVRONS_UP_DOWN, 16.0).color(k.c.icon_faint)),
        )
        .on_press(|s: &mut State| toggle_menu(s, ACCOUNT_MENU));
    Menu::new(ACCOUNT_MENU)
        .label("Account")
        .group_label("Signed in with ChatGPT")
        .trigger(trigger)
        .open(open)
        .placement(Placement::TopEnd)
        .min_width(224.0)
        .on_close(close_menu)
        .item(
            MenuItem::new("Sign out")
                .key("sign-out")
                .icon(&icons::LOG_OUT)
                .description("Your agents keep working after you sign out.")
                .on_select(|s: &mut State| {
                    close_menu(s);
                    auth::sign_out(s);
                }),
        )
        .build(k, layer)
}

fn sidebar(k: &Kit, session: &Session, layer: &mut Vec<El>) -> El {
    let pages = col()
        .w_full()
        .gap(2.0)
        .padding(8.0)
        .child(page_link(
            k,
            "page-tasks",
            "Tasks",
            &icons::CLIPBOARD_LIST,
            session.page == Page::Tasks,
            |s, _| open_page(s, Page::Tasks),
        ))
        .child(page_link(
            k,
            "page-memory",
            "Memory",
            &icons::BRAIN,
            session.page == Page::Memory,
            |s, _| open_page(s, Page::Memory),
        ))
        .child(page_link(
            k,
            "panel-connectors",
            "Connectors",
            &icons::CABLE,
            false,
            |s, _| {
                open_panel(s, Panel::Connectors(Box::default()));
                connectors::refresh(s);
            },
        ))
        .child(account(k, session, layer).mt(4.0));

    col()
        .key("sidebar")
        .min_w(256.0)
        .w(256.0)
        .h_full()
        .fill(k.c.bg_deep)
        .child(
            row()
                .w_full()
                .h(56.0)
                .px(8.0)
                .center_y()
                .child(workspace_switcher(k, session, layer)),
        )
        .child(
            col()
                .key("sidebar-scroll")
                .w_full()
                .grow(1.0)
                .shrink()
                .min_h(0.0)
                .scroll(ScrollSpec {
                    stick_bottom: false,
                })
                .child(agents_section(k, session)),
        )
        .child(pages)
}
