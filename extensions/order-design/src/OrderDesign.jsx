import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useTarget } from "@shopify/ui-extensions/customer-account/preact";

import { designImageUrl } from "./design-image.js";

export default async () => {
  render(<OrderDesign />, document.body);
};

// Rendered once per order line. Lines without a design render nothing, so
// ordinary products look exactly as before.
function OrderDesign() {
  const line = useTarget();
  const url = designImageUrl(line?.attributes);

  if (!url) return null;

  return (
    <s-stack gap="base">
      <s-text color="subdued">Your design</s-text>
      <s-box maxInlineSize="160px">
        <s-image
          src={url}
          alt="Your personalised design"
          aspectRatio="1"
          objectFit="contain"
          borderRadius="base"
          loading="lazy"
        />
      </s-box>
    </s-stack>
  );
}
