import { useMemo, useState } from "react";
import {
  Badge,
  Banner,
  BlockStack,
  Box,
  Button,
  Card,
  InlineGrid,
  InlineStack,
  List,
  Select,
  Text,
} from "@shopify/polaris";

import {
  copyPrintLayout,
  layerRole,
  photoSizeDifferences,
  rankSources,
} from "../lib/copy-print-layout";
import { missingPrintSettings } from "../lib/print-readiness";

const ROLE_LABELS = { photo: "Photo", picture: "Picture", name: "Customer text", wording: "Fixed text" };

const FRAME = {
  display: "block",
  width: "100%",
  height: "auto",
  border: "1px solid var(--p-color-border)",
  borderRadius: "var(--p-border-radius-200)",
};

async function adminJson(url, options) {
  const response = await fetch(url, options);
  let payload;

  try {
    payload = JSON.parse(await response.text());
  } catch {
    throw new Error("The admin session expired. Reload the page and try again.");
  }

  if (!payload?.ok) throw new Error(payload?.error || "Something went wrong. Try again.");

  return payload;
}

/**
 * Print settings for a design: copy them from a similar one, then compare the
 * real print file with Gelato's picture. Nothing is saved until the page is.
 */
export function PrintLayoutCard({
  mappingId,
  layers,
  printFileRequirements,
  gelatoProductUid,
  backgroundImageKey,
  aspectRatio,
  placeholders,
  templateLoaded,
  gelatoImages,
  onApply,
}) {
  const [sources, setSources] = useState(null);
  const [sourceId, setSourceId] = useState("");
  const [pairs, setPairs] = useState({});
  const [notes, setNotes] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const missing = missingPrintSettings({ layers, printFileRequirements });
  const sizes = useMemo(
    () => photoSizeDifferences(layers, placeholders, printFileRequirements),
    [layers, placeholders, printFileRequirements],
  );

  const ranked = useMemo(
    () => rankSources({ layers, placeholders, gelatoProductUid }, (sources || []).filter((s) => s.id !== mappingId)),
    [layers, placeholders, gelatoProductUid, sources, mappingId],
  );
  const chosen = ranked.find((entry) => entry.source.id === sourceId) || null;

  // The picture is only ever shown for the design it was drawn from.
  const design = JSON.stringify({ layers, printFileRequirements, backgroundImageKey, aspectRatio });
  const shown = preview?.design === design ? preview : null;

  async function during(name, work) {
    setBusy(name);
    setError("");

    try {
      await work();
    } catch (problem) {
      setError(problem.message || "Something went wrong. Try again.");
    } finally {
      setBusy("");
    }
  }

  const draw = async (body) => {
    const result = await adminJson("/app/api/print-layout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    setPreview({ ...result, design: body });
  };

  function choose(id) {
    setSourceId(id);
    setPairs(ranked.find((entry) => entry.source.id === id)?.pairs || {});
  }

  const applyLayout = () =>
    during("apply", async () => {
      const copied = copyPrintLayout({ layers, source: chosen.source, pairs });

      onApply(copied);
      setNotes({ ...copied, from: chosen.source.title });
      setSourceId("");

      if (copied.unplaced.length === 0) {
        await draw(
          JSON.stringify({
            layers: copied.layers,
            printFileRequirements: copied.printFileRequirements,
            backgroundImageKey,
            aspectRatio,
          }),
        );
      }
    });

  const replacePicture = (name, file) =>
    file &&
    during("upload", async () => {
      const body = new FormData();
      body.append("file", file);
      body.append("kind", "layer");
      const { key } = await adminJson("/app/api/background", { method: "POST", body });

      onApply({
        printFileRequirements,
        layers: layers.map((layer) =>
          layer.name === name ? { ...layer, print: { ...layer.print, imageKey: key } } : layer,
        ),
      });
      setNotes((current) => ({ ...current, pictures: current.pictures.filter((other) => other !== name) }));
    });

  return (
    <Card>
      <BlockStack gap="400">
        <InlineStack gap="200" blockAlign="center">
          <Badge tone="info">Step 6</Badge>
          <Text as="h2" variant="headingMd">
            Print layout
          </Text>
          <Badge tone={missing ? "warning" : "success"}>{missing ? "Print settings missing" : "Print settings set"}</Badge>
        </InlineStack>

        <Text as="p" tone="subdued">
          Where the photo, names and pictures go on the printed product. Copy it from a design with the same layout,
          then compare the print file with Gelato&rsquo;s picture. Nothing is saved until you save this page.
        </Text>

        {error ? (
          <Banner tone="critical">
            <Text as="p">{error}</Text>
          </Banner>
        ) : null}

        {!templateLoaded ? (
          <Text as="p">Load the Gelato template in Step 2 first.</Text>
        ) : (
          <InlineStack gap="200">
            <Button
              loading={busy === "sources"}
              disabled={Boolean(busy)}
              onClick={() =>
                during("sources", async () => setSources((await adminJson("/app/api/print-layout")).sources))
              }
            >
              Copy layout from another design
            </Button>
            <Button
              loading={busy === "preview"}
              disabled={Boolean(busy) || missing}
              onClick={() => during("preview", () => draw(design))}
            >
              Show print file
            </Button>
          </InlineStack>
        )}

        {sources && ranked.length === 0 ? (
          <Banner tone="info">
            <Text as="p">No other active design on this Gelato product has a print layout to copy.</Text>
          </Banner>
        ) : null}

        {sources && ranked.length > 0 ? (
          <Select
            label="Copy from"
            options={[
              { label: "Choose a design", value: "" },
              ...ranked.map(({ source, fits }) => ({
                label: fits ? `${source.title} (photo sizes match)` : source.title,
                value: source.id,
              })),
            ]}
            value={sourceId}
            onChange={choose}
            helpText="Closest first. Fonts, names and logos can still differ, so compare the pictures before you save."
          />
        ) : null}

        {chosen ? (
          <Box padding="400" background="bg-surface-secondary" borderRadius="200">
            <BlockStack gap="300">
              <Text as="p">Check that each part of this design takes the right place.</Text>
              {layers.map((layer) => (
                <Select
                  key={layer.name}
                  label={`${ROLE_LABELS[layerRole(layer)]}: ${layer.label || layer.name}`}
                  options={[
                    { label: "Choose a place", value: "" },
                    ...chosen.source.layers
                      .filter((other) => layerRole(other) === layerRole(layer))
                      .map((other) => ({ label: `Same place as ${other.label || other.name}`, value: other.name })),
                  ]}
                  value={pairs[layer.name] || ""}
                  onChange={(value) => setPairs((current) => ({ ...current, [layer.name]: value }))}
                />
              ))}
              <InlineStack>
                <Button variant="primary" loading={busy === "apply"} disabled={Boolean(busy)} onClick={applyLayout}>
                  Use this layout
                </Button>
              </InlineStack>
            </BlockStack>
          </Box>
        ) : null}

        {notes?.unplaced?.length > 0 && missing ? (
          <Banner tone="warning" title="Some parts have no place yet">
            <Text as="p">
              {notes.unplaced.join(", ")}. This design can&rsquo;t print until every part has a place. Try another
              design to copy from.
            </Text>
          </Banner>
        ) : null}

        {!missing && sizes.length > 0 ? (
          <Banner tone="warning" title="A photo is not the size it is in Gelato">
            <List>
              {sizes.map((size) => (
                <List.Item key={size.name}>
                  {size.name}: {size.gelato} in Gelato, {size.print} here
                </List.Item>
              ))}
            </List>
          </Banner>
        ) : null}

        {notes?.pictures?.length > 0 ? (
          <Banner tone="info" title={`These pictures come from ${notes.from}`}>
            <BlockStack gap="200">
              <Text as="p">Keep them if they are the same in this design. If not, upload the right one.</Text>
              {notes.pictures.map((name) => (
                <InlineStack key={name} gap="200" blockAlign="center">
                  <Text as="span">{name}</Text>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    aria-label={`Upload a picture for ${name}`}
                    disabled={Boolean(busy)}
                    onChange={(event) => {
                      replacePicture(name, event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </InlineStack>
              ))}
            </BlockStack>
          </Banner>
        ) : null}

        {shown ? (
          <BlockStack gap="300">
            {shown.missing.length > 0 ? (
              <Banner tone="critical" title="Missing from the print file">
                <Text as="p">{shown.missing.join(", ")}</Text>
              </Banner>
            ) : null}
            <InlineGrid columns={{ xs: 1, lg: 2 }} gap="400">
              <BlockStack gap="200">
                <Text as="h3" variant="headingSm">Print file (sample photo)</Text>
                <img src={shown.image} alt="Print file preview" style={FRAME} />
              </BlockStack>
              {gelatoImages?.[0] ? (
                <BlockStack gap="200">
                  <Text as="h3" variant="headingSm">Gelato&rsquo;s picture</Text>
                  <InlineGrid columns={Math.min(3, gelatoImages.length)} gap="200">
                    {gelatoImages.slice(0, 6).map((url) => (
                      <img key={url} src={url} alt="Design in Gelato" style={FRAME} />
                    ))}
                  </InlineGrid>
                </BlockStack>
              ) : null}
            </InlineGrid>
            <Text as="p">
              Check the position of the photo and names, the font, the wording, the colours and the pictures.
            </Text>
          </BlockStack>
        ) : null}
      </BlockStack>
    </Card>
  );
}
