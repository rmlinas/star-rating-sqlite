import '../src/widget/star-rating.js';

const params = new URLSearchParams(window.location.search);
const rating = document.getElementById('plain-rating');
const item = params.get('item') || 'demo-article';
rating.setAttribute('item-id', item);
rating.addEventListener('rating-success', (event) => {
  const {count, average, vote} = event.detail;
  document.getElementById('plain-confirmation').textContent = `Server confirmed ${count} ratings, average ${average.toFixed(2)}; your vote is ${vote}/5.`;
});
