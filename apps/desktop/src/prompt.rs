//! The system prompt the selected agent's next request carries, section by section, and its
//! tools. Mirrors `SystemPromptPanel.ts`.

use rune::{El, col};
use rune_kit::Kit;

use crate::session::Session;
use crate::ui;

pub fn view(k: &Kit, session: &Session, layer: &mut Vec<El>) {
    let name = session
        .chat
        .agent
        .map(|id| session.agent_name(id))
        .unwrap_or_default();
    let mut body = col().w_full().gap(16.0);
    match session.chat.view.as_ref().and_then(|v| v.prompt.as_ref()) {
        None => {
            body = body.child(ui::muted(
                k,
                "No system prompt yet: it's set when the agent first runs.",
            ))
        }
        Some(prompt) => {
            for (i, (section, text)) in prompt.sections.iter().enumerate() {
                body = body.child(
                    col()
                        .key(format!("section-{i}"))
                        .w_full()
                        .gap(6.0)
                        .child(ui::heading(k, section.clone()))
                        .child(ui::card(k).child(ui::mono(k, text.clone()))),
                );
            }
            let mut tools = col()
                .w_full()
                .gap(8.0)
                .child(ui::heading(k, format!("Tools ({})", prompt.tools.len())));
            for (i, (tool, description)) in prompt.tools.iter().enumerate() {
                tools = tools.child(
                    col()
                        .key(format!("tool-{i}"))
                        .w_full()
                        .gap(2.0)
                        .child(
                            rune::text(tool.clone())
                                .font(k.ty.mono)
                                .color(k.c.text_base),
                        )
                        .child(ui::small(k, description.clone())),
                );
            }
            body = body.child(tools);
        }
    }
    ui::dialog(
        k,
        layer,
        "prompt-dialog",
        format!("{name}: system prompt"),
        Some("What the model receives before the conversation, as of the agent's next request."),
        760.0,
        body,
    );
}
