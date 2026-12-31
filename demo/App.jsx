import React, {useState} from 'react';
import {StarRating} from '../src/widget/react.js';

const apiUrl = new URL('/api/v1/ratings', window.location.origin).href;
const params = new URLSearchParams(window.location.search);
const articleId = params.get('item') || 'demo-article';
const productId = params.get('product') || 'demo-product';

export function App() {
  const [confirmation, setConfirmation] = useState(null);

  return (
    <>
      <header className="hero">
        <div className="hero-inner">
          <p className="eyebrow">OPEN SOURCE · SQLITE · ZERO COOKIES</p>
          <h1>Useful ratings, without the tracking baggage.</h1>
          <p className="intro">An accessible custom element and a small HTTP API for articles, products, and documents.</p>
          <div className="badge">Synthetic data · loopback demo · no production requests</div>
        </div>
      </header>
      <main>
        <section className="demo-grid" aria-label="Rating examples">
          <article className="card">
            <p className="card-type">ARTICLE EXAMPLE</p>
            <h2>A field guide to better feedback</h2>
            <p>Thoughtful feedback helps readers and teams improve. This article and every rating beside it are synthetic demonstration content.</p>
            <StarRating
              apiUrl={apiUrl}
              itemId={articleId}
              label="Rate this article"
              onSuccess={(detail) => setConfirmation({item: 'Article', ...detail})}
            />
          </article>
          <article className="card product-card">
            <p className="card-type">PRODUCT EXAMPLE</p>
            <div className="product-mark" aria-hidden="true">OS</div>
            <h2>Open Source Starter Kit</h2>
            <p>A fictional product used to show that the same stable item contract works beyond editorial content.</p>
            <StarRating
              apiUrl={apiUrl}
              itemId={productId}
              label="Rate this product"
              onSuccess={(detail) => setConfirmation({item: 'Product', ...detail})}
            />
          </article>
        </section>
        <section className="confirmation" aria-live="polite" aria-atomic="true">
          {confirmation ? (
            <p><strong>Server confirmed:</strong> {confirmation.item} · {confirmation.count} ratings · average {confirmation.average.toFixed(2)} · your vote {confirmation.vote}/5.</p>
          ) : (
            <p>Choose stars and select “Update rating” or “Submit rating”. The aggregate changes only after server confirmation.</p>
          )}
        </section>
        <section className="details">
          <h2>One component, more than one stack</h2>
          <p>This page uses the React adapter. The <a href="/plain.html">plain HTML example</a> uses the same custom element without React.</p>
          <ul>
            <li>Native keyboard radio controls and visible focus</li>
            <li>Atomic vote updates and idempotent retries</li>
            <li>Per-item anonymous identity with explicit retention</li>
          </ul>
        </section>
      </main>
      <footer>MIT-licensed candidate · All names, content, and ratings on this page are synthetic.</footer>
    </>
  );
}
