import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import {
  formatDuration,
  formatSermonDate,
  isSafeHttpUrl,
} from "../../shared/format.js";
import type { Sermon } from "../../shared/schemas.js";

export interface SermonCardOptions<M> {
  readonly sermon: Sermon;
  readonly monthStyle?: "long" | "short";
  readonly showTags?: boolean;
  readonly collapsible?: boolean;
  readonly expanded?: boolean;
  readonly onToggleDescription?: M;
  readonly onEdit?: M;
  readonly onDelete?: M;
}

const DESCRIPTION_TRUNCATION_LENGTH = 150;

export function SermonCardView<M>(
  h: Html.H<M>,
  options: SermonCardOptions<M>,
): View.Content<M> {
  const {
    sermon,
    monthStyle = "long",
    showTags = true,
    collapsible = false,
    expanded = false,
    onToggleDescription,
    onEdit,
    onDelete,
  } = options;

  const formattedDate = formatSermonDate(sermon.date, monthStyle);
  const formattedDuration = formatDuration(sermon.durationSeconds);
  const needsTruncation =
    collapsible && sermon.description.length > DESCRIPTION_TRUNCATION_LENGTH;
  const descriptionId = `desc-${sermon.id}`;
  const hasSafeAudio = isSafeHttpUrl(sermon.audioUrl);
  const tags = showTags && sermon.keywords ? sermon.keywords : [];

  return h.div
    .class("sermon-card")
    .attr("data-id", sermon.id)
    .children(
      h.h3(sermon.title),
      h.div
        .class("sermon-meta")
        .children(
          `${sermon.speaker} • ${formattedDate} • ${formattedDuration}`,
        ),
      tags.length > 0
        ? h.div
            .class("sermon-tags")
            .children(
              tags.map((tag, idx) =>
                h.span.key(`${tag}-${idx}`).class("tag").children(tag),
              ),
            )
        : null,
      h.p
        .class(
          "sermon-description",
          needsTruncation && (expanded ? "expanded" : "collapsed"),
        )
        .attr("id", descriptionId)
        .children(sermon.description),
      needsTruncation && onToggleDescription !== undefined
        ? h.button
            .attrs({
              type: "button",
              "aria-expanded": expanded ? "true" : "false",
              "aria-controls": descriptionId,
            })
            .class("read-more")
            .on("click", onToggleDescription)
            .children(expanded ? "Read less" : "Read more")
        : null,
      hasSafeAudio
        ? h.audio.attrs({ controls: "", src: sermon.audioUrl })
        : h.p.class("error").children("Audio link unavailable."),
      onEdit !== undefined || onDelete !== undefined
        ? h.div
            .class("sermon-actions")
            .children(
              onEdit !== undefined
                ? h.button
                    .attr("type", "button")
                    .class("edit")
                    .on("click", onEdit)
                    .children("Edit")
                : null,
              onDelete !== undefined
                ? h.button
                    .attr("type", "button")
                    .class("delete")
                    .on("click", onDelete)
                    .children("Delete")
                : null,
            )
        : null,
    );
}
