//! Small view helpers the pages and panels share.

use rune::ScrollSpec;
use rune::{Color, El, TextEdit, Tx, col, el, row, text};
use rune_kit::{
    Button, ButtonVariant, ControlSize, Dialog, Field, Kit, Select, TextArea, TextInput,
};

use crate::session::{Session, active};
use crate::{Screen, State};

/// Finds a field's `TextEdit` in the session. When the form that showed it has gone, edits land
/// in `State::scratch`, so a late event can't touch the wrong field or panic.
pub type EditAt = fn(&mut Session) -> Option<&mut TextEdit>;

pub fn edit_at(s: &mut State, at: EditAt) -> &mut TextEdit {
    let found = match &mut s.screen {
        Screen::Ready(session) => at(session).is_some(),
        _ => false,
    };
    if found
        && let Screen::Ready(session) = &mut s.screen
        && let Some(edit) = at(session)
    {
        return edit;
    }
    &mut s.scratch
}

pub fn input(edit: &TextEdit, label: &str, placeholder: &str, at: EditAt) -> TextInput {
    TextInput::new(edit)
        .label(label.to_owned())
        .placeholder(placeholder.to_owned())
        .width(None)
        .on_edit(move |s: &mut State| edit_at(s, at))
}

pub fn area(edit: &TextEdit, label: &str, placeholder: &str, at: EditAt) -> TextArea {
    TextArea::new(edit)
        .label(label.to_owned())
        .placeholder(placeholder.to_owned())
        .width(None)
        .on_edit(move |s: &mut State| edit_at(s, at))
}

/// A labelled form row.
pub fn field(k: &Kit, label: &str, control: El) -> El {
    Field::new()
        .label(label.to_owned())
        .control(control)
        .build(k)
}

/// A labelled form row with a help line under it.
pub fn field_help(k: &Kit, label: &str, help: &str, control: El) -> El {
    Field::new()
        .label(label.to_owned())
        .control(control)
        .suffix(help.to_owned())
        .build(k)
}

pub fn title(k: &Kit, label: impl Into<String>) -> El {
    text(label.into())
        .font(k.ty.body_medium)
        .color(k.c.text_base)
}

pub fn heading(k: &Kit, label: impl Into<String>) -> El {
    text(label.into())
        .font(k.ty.small_medium)
        .color(k.c.text_faint)
}

pub fn muted(k: &Kit, label: impl Into<String>) -> El {
    text(label.into()).font(k.ty.ui).color(k.c.text_muted)
}

pub fn small(k: &Kit, label: impl Into<String>) -> El {
    text(label.into()).font(k.ty.small).color(k.c.text_muted)
}

pub fn error(k: &Kit, label: impl Into<String>) -> El {
    text(label.into()).font(k.ty.ui).color(k.c.danger.fg)
}

pub fn divider(k: &Kit) -> El {
    el().w_full().h(1.0).fill(k.c.border_muted)
}

/// A small rounded label, such as a task's status.
pub fn badge(k: &Kit, label: impl Into<String>, ink: Color, fill: Color) -> El {
    row()
        .px(6.0)
        .py(2.0)
        .radius(k.radius.xs)
        .fill(fill)
        .child(text(label.into()).font(k.ty.small_medium).color(ink))
}

/// A row of buttons, start-aligned.
pub fn actions(buttons: impl IntoIterator<Item = El>) -> El {
    let mut r = row().gap(8.0).center_y();
    for b in buttons {
        r = r.child(b);
    }
    r
}

pub fn button(
    k: &Kit,
    label: &str,
    variant: ButtonVariant,
    f: impl Fn(&mut State, &mut Tx) + 'static,
) -> El {
    Button::new(label.to_owned())
        .variant(variant)
        .control_size(ControlSize::Small)
        .on_press_tx(f)
        .build(k)
}

/// A button that does nothing while `enabled` is false (its handler is left off).
pub fn button_if(
    k: &Kit,
    label: &str,
    variant: ButtonVariant,
    enabled: bool,
    f: impl Fn(&mut State, &mut Tx) + 'static,
) -> El {
    let b = Button::new(label.to_owned())
        .variant(variant)
        .control_size(ControlSize::Small);
    let b = if enabled {
        b.on_press_tx(f)
    } else {
        b.state(rune_kit::State::Disabled)
    };
    b.build(k)
}

/// A select menu over `options`; `pick` gets the chosen index. Its open state is the session's
/// `select`, keyed by `key`.
pub fn select(
    k: &Kit,
    session: &Session,
    layer: &mut Vec<El>,
    key: &str,
    options: &[String],
    current: Option<usize>,
    pick: impl Fn(&mut State, usize) + Clone + 'static,
) -> El {
    let open = session.select.as_deref() == Some(key);
    let key_owned = key.to_owned();
    let labels = options.to_vec();
    Select::new(key.to_owned(), options)
        .current(current.and_then(|i| options.get(i)).map(String::as_str))
        .open(open)
        .fill()
        .on_toggle(move |s: &mut State| {
            if let Some(session) = active(s) {
                session.select = if session.select.as_deref() == Some(key_owned.as_str()) {
                    None
                } else {
                    Some(key_owned.clone())
                };
            }
        })
        .on_close(|s: &mut State| {
            if let Some(session) = active(s) {
                session.select = None;
            }
        })
        .on_choose(move |s: &mut State, label: &str, _: &mut Tx| {
            if let Some(session) = active(s) {
                session.select = None;
            }
            if let Some(i) = labels.iter().position(|l| l == label) {
                pick(s, i);
            }
        })
        .build(k, layer)
}

/// The notice bar: the last request error, with a dismiss button.
pub fn notice(k: &Kit, message: &str) -> El {
    row()
        .key("notice")
        .w_full()
        .px(16.0)
        .py(8.0)
        .gap(12.0)
        .center_y()
        .fill(k.c.danger.bg)
        .child(
            text(message.to_owned())
                .font(k.ty.ui)
                .color(k.c.danger.fg)
                .grow(1.0)
                .shrink(),
        )
        .child(button(k, "Dismiss", ButtonVariant::Ghost, |s, _| {
            if let Some(session) = active(s) {
                session.notice = None;
            }
        }))
}

/// A two-step delete: the first press arms it, the second runs `f`.
pub fn confirm_button(
    k: &Kit,
    label: &str,
    armed: bool,
    arm: impl Fn(&mut State) + 'static,
    f: impl Fn(&mut State, &mut Tx) + 'static,
) -> El {
    if armed {
        button(
            k,
            &format!("{label}: are you sure?"),
            ButtonVariant::Danger,
            f,
        )
    } else {
        button(k, label, ButtonVariant::Ghost, move |s, _| arm(s))
    }
}

/// Text the person can select and copy.
pub fn mono(k: &Kit, body: impl Into<String>) -> El {
    text(body.into())
        .font(k.ty.mono)
        .color(k.c.text_base)
        .selectable(true)
        .w_full()
}

/// A card: a padded, rounded, filled column.
pub fn card(k: &Kit) -> El {
    col()
        .w_full()
        .padding(12.0)
        .gap(8.0)
        .radius(k.radius.md)
        .fill(k.c.layer_01)
}

/// A panel's dialog: sized to its content up to the window, with the body padded and
/// scrolling when it's taller. Escape, the close button and a click outside close the panel.
pub fn dialog(
    k: &Kit,
    layer: &mut Vec<El>,
    key: &str,
    title: impl Into<String>,
    description: Option<&str>,
    width: f32,
    body: El,
) {
    let padding = k.metrics.dialog.as_ref().map_or(16.0, |m| m.padding);
    let mut d = Dialog::new(key.to_owned(), title.into())
        .open(true)
        .width(width)
        .fit();
    if let Some(description) = description {
        d = d.description(description.to_owned());
    }
    d.child(
        col()
            .key("dialog-scroll")
            .w_full()
            .shrink()
            .min_h(0.0)
            .scroll(ScrollSpec {
                stick_bottom: false,
            })
            .child(col().w_full().px(padding).pb(padding).child(body)),
    )
    .on_close(crate::session::close_panel)
    .build(k, layer);
}
