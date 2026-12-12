// Original still for a fictional art stream. All elements are local, including the sample video.
const repeat = (count, draw) => Array.from({ length: count }, (_, i) => draw(i)).join('')
const trees = (x, count, step, hill, height, color) =>
  `<g fill="${color}">` + repeat(count, i => {
    const position = x + i * step
    const size = height * (0.56 + 0.37 * Math.sin(i * 19.37) + 0.15 * Math.cos(i * 6.86))
    return `<use href="#fir" transform="translate(${position} ${hill(position)}) scale(${size / 100})"/>`
  }) + '</g>'
const shore = x => 579 - 0.0004 * (x - 835) ** 2
const rocks = x => 915 - 0.00045 * (x - 800) ** 2

export const dusk = `<svg xmlns="http://www.w3.org/2000/svg" width="2560" height="1440" viewBox="0 0 1600 900">
  <defs>
    <linearGradient id="sky" x2="0" y2="1">
      <stop stop-color="#31205d"/><stop offset=".24" stop-color="#8350a4"/><stop offset=".61" stop-color="#ef7590"/>
      <stop offset=".85" stop-color="#ffac7f"/><stop offset="1" stop-color="#ffda98"/>
    </linearGradient>
    <linearGradient id="lake" x2=".1" y2="1">
      <stop stop-color="#f68a9c"/><stop offset=".32" stop-color="#ac6098"/><stop offset="1" stop-color="#302964"/>
    </linearGradient>
    <path id="fir" d="M-2 1v-18l-17 3 6-8-11 2 13-15-8 2 11-14-8 3 9-16-5 1 8-16-4 2 8-27 6 23-3-1 8 17-5-1 11 16-8-3 9 15-6-1 11 14-9-1 7 9-19-4V1z"/>
    <path id="bird" d="M-17-6q11 0 17 6 4-9 14-11" fill="none" stroke="#442752" stroke-width="3" stroke-linecap="round"/>
    <g id="bank">
      <path fill="#3d2c66" d="M0 297q120 65 203 89l77 53 98 12 157 87 233 37 151-16 70-19 58-5 147-44 94-67 51-5 261-104v299H0Z"/>
      ${trees(0, 201, 8, shore, 59, '#3d2c66')}
      <path fill="#342655" d="M0 279q265 195 395 211l191 70 220 29 265-28 116-49 176-30 237-158v290H0Z"/>
      ${trees(0, 108, 15, x => shore(x) + 26, 92, '#342655')}
    </g>
    <clipPath id="water"><rect y="592" width="1600" height="308"/></clipPath>
  </defs>
  <rect width="1600" height="611" fill="url(#sky)"/>
  <g fill="#ffe2d4">${repeat(93, i => `<circle cx="${i * 577 % 1600}" cy="${i * i * 7 % 238}" r="${i % 4 / 2 + .5}" opacity="${(i % 6 + 3) / 10}"/>`)}</g>
  <circle cx="929" cy="395" r="118" fill="#ffedb4"/>
  <g fill="#ffb19a">
    <path d="M26 218h183l60-16h133l32 10h140l78 19H213zM684 349h109l47-12h34l69 14H719z"/>
    <path d="M990 302h74l90-22h44l49-22h150l97 30h106v16zM1264 184h51l54-12h69l70 14z"/>
  </g>
  <path fill="#d76c90" d="M0 366 280 299 403 372 497 388 601 427 734 365 752 375 810 418 873 439 944 466 1032 410 1096 389 1208 334 1239 352 1358 384 1600 270V610H0Z"/>
  <path fill="#98518b" d="M0 402 122 367 211 299 291 342 375 317 543 401 569 402 778 474 943 521 1050 468 1094 463 1153 424 1214 410 1419 302 1600 293V606H0Z"/>
  <path fill="#724582" d="M0 245 256 368 345 374 507 463 597 480 809 559 1009 530 1148 470 1300 431 1520 327 1600 315V610H0Z"/>
  <use href="#bird" x="641" y="290"/><use href="#bird" x="700" y="245"/><use href="#bird" x="731" y="281"/>
  <use href="#bank"/>
  <rect y="592" width="1600" height="308" fill="url(#lake)"/>
  <g clip-path="url(#water)">
    <use href="#bank" transform="translate(0 1184) scale(1 -1)" opacity=".49"/>
    <g stroke-linecap="round">${repeat(96, i => {
      const y = i ** 1.27
      const x = 929 + Math.sin(i * 57.6) * (31 + y * .27)
      const length = 65 + 26 * Math.cos(i * 7.4)
      return `<path stroke="${i % 2 ? '#ffdf9d' : '#ffab89'}" stroke-width="${1 + i % 4}" d="M${x - length} ${592 + y}h${2 * length}"/>`
    })}</g>
    ${repeat(270, i => `<path stroke="#eba2c8" opacity=".43" stroke-width="${i % 3 + 1}" d="M${i * 571 % 1600} ${593 + i * 37 % 310}h${11 + i % 63}"/>`)}
  </g>
  <path fill="#201b43" d="M0 538 353 593 465 618 526 626 592 644H0ZM1600 445 1466 555 1373 583 1157 605H1600Z"/>
  ${trees(0, 14, 26, x => 558 + x * .145, 214, '#201b43')}
  ${trees(1300, 21, 16, x => 607 - (x - 1300) * .33, 150, '#201b43')}
  <g fill="#21183e">
    <path d="M359 604v-97l54-48 50 51v115zM344 516l69-68 67 68-54-4-14-39-14 39z"/>
    <path d="M381 485v-33h12v25zM455 622h217v9H455zM603 627h6v28h-6zM655 627h7v33h-7z"/>
    <path fill="#ffbd75" d="M388 533h22v24h-22zM415 533h22v24h-22zM388 562h22v20h-22zM415 562h22v20h-22z"/>
  </g>
  <path fill="#15132e" d="M0 609Q312 812 606 888L900 925 1600 620V900H0Z"/>
  ${trees(0, 13, 28, rocks, 440, '#15132e')}
  ${trees(1235, 14, 28, rocks, 440, '#15132e')}
  <path fill="#100f24" d="M0 688 304 832 529 900H0ZM1600 712 1360 810 1113 900H1600Z"/>
  ${trees(0, 5, 56, x => rocks(x) + 133, 680, '#100f24')}
  ${trees(1384, 6, 45, x => rocks(x) + 143, 760, '#100f24')}
</svg>`
