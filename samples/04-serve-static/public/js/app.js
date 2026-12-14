const res = await fetch('/api/time');
const { now } = await res.json();

document.querySelector('#time').textContent = now;
