"use strict";

// MAIN world：把页面“提示音”的 Web Audio 哔声替换成 dadada（音频已内嵌）
(() => {
  const SOUND = "data:audio/ogg;base64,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sAMHALADC6HQkJUAQB4AAEGIUowxxpyUUinGnHNOSqkUY845J6VkjDHnnJNSMsaYc85JKR1zzjnnpJSMOeecc1JK55xzzjkppZTOOeeclFJKCJ1zTkoppXPOOScAAKjAAQAgwEaRzQlGggoNWQkApAIAGBzHsjRN0zxPFDVJ0jTP8zxRNE1NsjTN8zxPFE2T53meKIqiaaoqz/M8URRF01RVriuKpmmaqqqqZFkURdE0VVV1YZqmqaqq6rowTVFUVdV1Xciyaaqq68oybNs0VdV1ZRmoqqrKriwD11VV15VlAQDgCQ4AQAU2rI5wUjQWWGjISgAgAwCAIAQhpRRCSimElFIIKaUQEgAAMOAAABBgQhkoNGRFABAnAAAgJKWCTkoloZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWTUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUklJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJJKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZRSSimllFJKKaWUUkoppZQKANCNcADQfTChDBQashIASAUAAIxRijEIqcVWIcSYcxJaa61CiDHnJLSUYs+YcxBKaS22njHHIJSSWou9lM5JSa21GHsqHaOSUksx9t5LKSWl2GLsvaeQQo4txth7zzGlFlursfdeY0qx1Rhj7733GGOrsdbee+8xtlZrjgUAYDY4AEAk2LA6wknRWGChISsBgJAAAMIYpRhjzDnnnHNOSskYc85BCCGEEEopGWPMOQghhBBCKSVjzjkHIYRQQiilZMw56CCEUEIopZTOOQcdhBBCCaWUkjHnIIQQQgmllFI65yCEEEIopYRUSimdgxBCKCGEUkpJKYQQQgihhFBSKSmFEEIIIYRQQkolpRBCCCGEEEpIpaSUUgghhBBCCKWUlFIKJZQQQiihpJJKKaWEEEoIoaRUUiqplBJCCCWEkkpKKZVUSighhFIAAMCBAwBAgBF0klFlETaacOEBKDRkJQAQBQAAGQcdlJYbgJBy1FqHHIQUWwuRQwxajJ1yjEFKKWSQMcaklZJCxxik1GJLoYMUe8+5ldQCAAAgCAAIMAEEBggKvhACYgwAQBAiM0RCYRUsMCiDBod5APAAESERACQmKNIuLqDLABd0cdeBEIIQhCAWB1BAAg5OuOGJNzzhBifoFJU6EAAAAACABgB4AABAKICIiGauwuICI0Njg6PD4wNEAAAAAADQAOADAAAJASIimrkKiwuMDI0Njg6PD5AAAEAAAQAAAAAQQAACAgIAAAAAAAEAAAACAk9nZ1MAAEBHAAAAAAAAzDWkBQIAAAB7ehvgKi4zLjItLi4y4cfLJiYoMC8wNTbex8TQIysoKSknKCwwLTjgv8fIxbyuvbwyR0G8NPKLqbp1IIeDy5+cFeQr1V0vm6F97t1+V8bI16l/Pr9R8+JUJ5yMzRO0PGcMMuaxQgmwP5nvPcGM4eCy5P19l/VhRyt1XCwWb11js+9vwv5b+np/S3sz+1I5CwD0xGmA/sJtDTClsj4XIocUDJx9FLjURJPC5j59cZ1DVW8uezbbe3Jus9yXHCwAPL8+UKKfBjeTGbUik2BWJgT7n9NMPaSS5UabLSntqvZJw5GkSy4P/Z/xiLn7jLxf2wk0w4YOy9AaADTV6V2mwIg4WEOW5RPt6XmNq5joaI0Wql+nNLqLDuwLea/vGyU0SQvCLUmqCFNsP0RUHOwl+kqqCqNph2PpercSPMoso9CpnVr/2CT0Oxx+KHcANEsbA2uWWGmY2HOmlJxBgz1bOnKq+kmSqP2vGvsfHQv3SRGTP67fv7vM/0e+AjRPTLSaJ3UKsMaptggyrHAw9uWPMTy3QhtifFy1qb7EVSd1GZLMnZOccQ+rVTuEeHcXeqnkOVIAOhvE8aH+k1K4hAtsInlCFYCfKym3S/yWpKsMLuESbgfbA3APAQDsmRSwRXF+ncnyxwOQ5YqDaR23QVlNMsomALCsMHBfAfQbMEUwhJjyyyd5jRRhXs1NGyqKikqK2i/XCQA07WFVCQRgtxEKAC4zrI6TT+CCShhwuwxwqC3nT/esc7+9/eS8gE1e12qkGMlUBYR8bRhtYDgcnVf28cr1TbPmOZHr5tq+dmr3YZzfeA6rCQOJZXuYmto49muv1u3Po/+ZjzD7G/hUaK4k+3wbi+MNtb2t5baeyB0B/ohDFiGAPYw+9id/qIsBjzhgWwLosxm8zqf6bKaCP2FVol6pRgI4hYk26zVdUpw+htdonjcAAOhNu14RFbK5aRpJ3tJLkgKU4cRn7czMTgGKUpUHAJnrAyye+VB+L9F02UOdGtBvf74R+0uq7MQuIVNvghwOxFHCkWN0U5tzXHCcNDlSRQzQpt+c3vz7Hl7EKfphm4L69eU3n/HKMeY8s2ZgOEvMtcvxkzt/Qo41OvuA5bAr4vjpcPh+cic74xNOcoyfDlgns9YImxzB51fIY7XeV6rpgp5FWJe2gMIGAGPVb6JEwOED2u1pt4EXBg6en+ssNfyPAZnaRKZaSipOaowOvkcTZAFGdYVjLY2kZMJAyICIbBL3LImiAGG4eL61QyGkyZ7OoWyfcF00+k7mQ6yvIppSUwADx1g97wjxPpRwa7Tt3a/l1aKOocEySENwCc4jJ9tmOmZXHC+z9pm1VJj3i85wUplmQQoivcxvMyMFkogUq8PRikICVmf9Wz7Fs1pDdo0hUfXTxa7DSpSRKmUAvLiNAYhtLpVQteXi/ODJ/tzNhVOyacyq3camrBOUj1UYfalUrgHEOGtMN+sYiILlOMNY+YN1L/vyO+tKNdnFpKollVrvISnWxyjcCrw2mhivjbFMkK+S8GAV3NRSFCFXFN2h033UUaazNxv/79uTfRPbJhXcwv0KlQOPgkLVaoUSkYITkg3Cci+62aPVaHOjnWg9hjpBCqZpGoIV/G/XLqi/OAv8ygGD/EppMtqiSZEgCxIFs3rPw1GOa00EYizZFkPVbRdrjHfiWHsn+ZyN+om7JgzBDqMOw2kAlJktoogHZ4qie+UNnJ3SzYHT5PCIGsPV0IPrfq7MnY7s0e57eDHpVkTN3gFTU2jBiONSJFGamAF2ldSrqKt/JFlPcl4SOW+7T1wTkUSmVOvfEGv949L3wTQZIpcAPM9xpUxNCwI4gUma9BAoJUjkOz2vtGvVE0EFK2tXLI0bV4uHw3mltk8kItQpmrvSKDO/cpQz2llEHCEAud0I45f4LGmj2LvkS4QWCV4RAPswKOWD707bZTSqh0fcjr7v9QAewPASQMA0Ei/NEkv6J8BqzMaiaaqC4mgMQgHAshBCVtpatADjuRRWFiDLYg9rJqmr+bI9Fo2oIFvD0IxD01QRwODVJwJLxvWSYQEAYnfVFJi+LgAApKyLAZBMiQCSpIovuxug7tc6su/YZVMAZLIw7+XEOP9J7rCyX6hCludq3DE0/DlPOzdYEnGZSnEX3JQVzEOult86voth3ILx2ufOS8567D3hw+cXOzL9/5zF9hwSXtmTPCeAiDTqd6f8Cwm6ZFA9DLnsMdUSQCrPdZvy3omuSqgeHrGqjPn6xX0HcBvYngU2ijGKSpQjPS0rnJBIscoWArCC0KqbS0i+IBAQdsmiUbkqLDe7j5/PLkEB6P3qg1vA6hZtAwCa1TBPBQBwWaUBOAA9HEEh6H/NDTrbGA1AqhwA9Hg7jwEpgPV6mzrhcMThk507HE8eilmdnXRzuOMb7ufb4bHi1xwdfL7pvK6+jz4lyfX7+pw8+bGOWYp+zekEDsuiD974wtoIgL6S/A5ioxzSNMKYhAJABw4K5UCPix44DCthVc6/ZP9FdaKpteqxRQCyAmA4n9p0QrY0Ys6SqctkTDk2PacLu0VjaQU75ogohP2dYHUdznrC1Bsw/5XZFUCxJUTA56u+cCKj5FR2o8y87HAf5dbaww7kctGn4VyzCKCXDe6afq2URlbd+GsifARK6J0fdm7h6hCvfCuGMXqJOEUa89u4UWbFUpJ12jWaG+M6nOohUpScjAzfpqObzLMYhoUULQD2+OpXxLMJmL0Lh+TK46tued5BwuxdHUfKqriW2xYOC1crNp99SenIYb+6B8eWtmfGzblUABrJ2Mn5MvINPJtdnBrzRc1YyOiSfNMpjIfumnGaHbYuQlPQRsdMzYr1ioZecBIltUQ61cA2et36SKWXO/ZuyKs2jvKzAA2BPhyNmegzycbwI1pF2GFYGQxlaMmsQwfoCpVdfL9Wknid8HND7+ye15QUtQ99bTzx4s2Gf3a6jbv3bedNf9jVz45HHOJpXvhx40Bd8bM+SkGhcO0AtLhiKlobdQDZn2cQ0foAuFaL+hfbJRbi4VjPIW+VEL1vcwPEOFdAFuMYKIKyWyDSwdfmuQZny0VZc1nQob4aFVKI18n0GkO2HO9+w1UFxDhrRDnbGCiS6n4u8cHOxiU0wplqsu2+1uhzKUQ+leB0mRaWmCuKCrw2a0v44hhUwF4cjyQAPSAY5vVSvOOLxWGDcZrq/9zrsyGOWbmvDSMNvDot4WIcgcrkThaIB8FcsDb1n/XY+PVSaUqzuVd5+fif6hWlFDoL5QLEuIlKzDivQqiSEFMYDKaSm4SzUTJM23ba/5WdGVeGkl/ce4S8oALEtg1iaqxzU4Kqjj0i0DA4PVFztMy0hQ/vKt1tgvp8BUeubTwpjhQVzLQYpjXNBQL2QzmVASF7ADGgycEnxy0lsj1wja+mloAbe0+ZvYa12T//T13EPucpIPaBN5Sa35ocZCbOafDKFjVNjxebr4qQRPWi9Qkp99x03YNGzficOjlgShfcyHk+kNwoXw9M2XH6zKDB2UY7LS43u6r+qPeF40e/hNVByWuSX7eZQmkeuzMcTwcvkDyxOVGRByFKk6FgIh5rUSTa3E1N0quuWpEyrJcxT9e7xyes2uSkKSfL7P7d2yLtHXtDqlqaJD0UANosfEuTv00XExcVTFG5FIlcyG8vum8o6t/0yMeLCqKEe9BvX5SRkZFFtahl4ISugQWGUE3kzdPsA4AcxJNiuSIlE5OELM2yqtXOY0iTNEkzsrmLMrODaZImaZKdHnD59DzSJE3SJH13RLADL0QAKgCk116YhiC9LFgmAAA0m/sUgC5Xy90GiEIDAHO5AceNI3JJl+MVFHDsfMBropDTCADcU4HVNG06DdtLSjg+AnxODHJkc5A7wrRFVxJfD8ohbcrD0f9KVfu1zI174ouL9EkEBaM/jP5dYRYBXjqkkRQAe9b9dMn6o/TPjF8T5lQIjSoAnmH508Snon9on0sRqwFAmz5AwJpbEHBAQZCasac/AEowctJUshEByAB05v1/c0QAAIoOtQAIAJrudbUCIj6ZT5agAABBY4pvBm7G2NZ7CgBApOluU2g61ARsAdBBtrIYlwzHzhV0now87RJJ29iz728bd8rG4/yvF7wG8oTX+i/TcWnPiTSjwFESLfphwCcQnFeZUGhYQxxBYdAg1meouTE6lJSacQE+WqSSF4CmHv81v/0o9g/6ZrByWhQyEABndvxXfL5H4X+QXzpjNQBomABoD8BNoGTaOecKkggohn86AFEAKAhK2iAuACBtPRQAAAAAAIymj900AKy82NubqgAiEk3ZbgHsoB0/bhtTwGXiWQEAiFBXqVUBtssAEUkqAFimG8wBT2JeOS4EGyiTLxcSoCTDs6mkyrfOb3JKonM7Pl53J3aOecbBxfXpvCxS3yoUXPXNUG9pZSMjPnMk5KSPeMynaI3BSlIy7n0A3jkElBSAWp/+FL/98Mv+FAGhQ0hVAWjK408KOPz+SqgC/QCiVlQD0AoAu5vYr4HlFRaSJ/wDBhTjgg1QJgCAcDRWwot8cc4AQC42gipLPA+rCAAAQEcTWx8AoOPLSwEAgNXGLhtxT2av3Tr9ssHt4JjA9Hpk/HtV4PJsJuIYxzGO3dtsALLmL6abrOsWe6Li1aXbKP/PMNvZoNGpPePWVmxPK3GSCq22UBr2Tem2b26DzF5BqScMpZeNgVCJuGhfW30Iu7FimgM+KiQkEADupzuGX3+SH97BIkqHSPICwB7L0/bxpu8wsDoAaLTawJonQxTHV1sAOzN4YoWyOHsABaDS4FN1DAAAgGN2+pMFANR8wSg/BRSxGKmUDAAKiIxlfXRRAABpXbFvgIIgw8q6AZGeAgBJhkO7NshecZ1f3DBGo9CbzNEJfKH/RwyfycGkg7TBuF8nO5IqAD2JVwYZPgcOFs1gg+hH6sklG6OKccb5kYJg6jbi9XM0XzW+XO3GdQXDUxMrJCqrGK2cBF5KJCQQAO/V/Cg+//NQ1EmBUqIiEP/Tpj/T9eUql8QE9EE7gBZOrQEATwDA7AWeAje/lgNggQXVDQSYaWGJZXQqAJTMhrFKwOAEAAAADAAQX3IMwC+NLiEAACeRCgCa1Y9bAIAAcduqIFWyu1IAwGuB1ADYrZiImWwJYv7TAVKoRLA5U4AkCMJlbQXVsJMAAIyZEnFl0HRWAC1IYf2cStmRCoxKBSvYCJYuy8XKE0t9tDAkQskSeE4QIYgDfhokNBAA+8Gf4/Ofen0Ni0gFAkkKgDPwY/s16Rs8QHEDIBsrAFooGlcAuAm0WD2kUxcADiiT2CbclBLBEyEAELWHBSje84kAYAAAAFJ3fzMA+km7AAAAbTN6IgN18RoAAOj4MoBt5xYAAGLNQhohNq8L8aVgBAnsG1IkdLm/agHuFFdTJE2nCEFLASBUcuwFobfPmxquOl63RPisRYX/cPcLbpPh+CURAUxUrOkEPgqEmhMAa+JH8vvh148bxJwOkeQFwBndf8Nn4wFnCTPQCwAtonKcAPAEAJn1jqfA2jAArEA2KAxLVspEjKURQAmUeE4IAAAAAABlTocAtNfFAgDA3oEikCDteJoAACDDwhUAAKXWO1wBsVo8AgAAXW3CagTKFACS+HLMC9zGmLY5GcBNAq7rfgJ2pwNw1fOKYYRa43oX6P879TDJOgjFOt9/3/fjal3r15lLZr2mBOv04ZSiyiqhQKq4amyoT2dnUwAE8loAAAAAAADMNaQFAwAAACdeIY4Fv7nJucgeGlQYFAD2G39l+tjE/leYEKNFnnIC4OzTvzT9Nuj9IxmrAlSaE0AzC3gCgH014RlxXg0AAhYREpIIWBAmGE64nEZkKCqXA0A1fgtlAAAAAED7fwH0hppEAQAA0G0jAEhOuoABxPJ7FqIAAMj6sU8BACAVoAT45WzlBgDgU64CAAzr3zQAUXrs0AAY4332fvE2BID0OaYjgzQ9NmmKMtaNgSAOdl8rcR3smHA6aLjZtciNk6hdWEFgNZKQiIYrAt4J5CkQAOvFX2g+pprYX0aM+gjKC0Dz4Cc0vwI5LYIQVgWoLwJAh2LOTAB4AoB+c8IzuRvbAEASFdQQBBMsCMMMMFYSLgFE/S0A4h1eAAAAAABQnk4drM44AwAAoEQP833CAgEie8XOgFu9RQMAQJUpAP0WNAUAAED5ZqcgpNvBCABUZDUVCnf02vaiFIIeb8PKbgVQ1fWxeQgyHgYA1s2CBfDrjrCTTBROTGCLYZUQPyHQtBCJLFwifukjABCA21f+hRJAvf4fZxEi08chTgCae/MXmt8V/StKJMCqgCwaSwAtcq0BgFtgkqeQxdQBAMxNUc4bnMUsi1EAKGR/RwASjAAAAACAIF5ftBiQfCQAAIBm3Pdw3I4LUEiPxQL0sRUQuG7AgCpAplAAKgBgeYVrAHI1hFpVCQDwiZbpVbreKwDq7O+mLukeepJszp3MvfvbudOB39lev77CppP6FRhiCeJ93e9zpZDNllb387rp9Pq+jqkYV3YmNQggsaJ+4bws3kgDBC8AzwlmwJOH8mARjTeOUwSQU4Xtc/LAGxbgBkC06wHQ6APYTGG85IrRTMZyojsAKP+2gIC9OioMAACi0oUkmTpaCogSZosmjcG27PLh2+uiSfHyyc4FCL6gIhfk3IQB+ucu0GUI5B6Z493YUTIIVIyGLkidp3lt7mQIHI9zo5bu4FpLOjDvMIZLnm+achetfoFAHf1jFvERssk9s49sd9PcdIkvTo5tbspwNBSCBaz48XYdjwPeCMNSCkBzh/P0OORUi3hpfAEBBaDTYN5eg5x24MZpRVXVKn3EhQgH0XTcKM3Nm5qKBkbjdjyFiRE0aWJ/0Cg6dZkBBh4ETSqWBalKTXz59+Cmr06uF3IdLMVyAGnWZLQdI47rpQrZMXbO6betzrmv6ehw7IetyypyzhxZ+BqOJ2O2c4cV15fng7Hz8XDsfDuszh6zx+F55HD8kBX40Lb46vDxo7/pi537s9r+nHh8jBXvPa+ZE7ySE1aMndHPDWjLHY4vRrt9GA==";
  const PATCHED = "__grabAssistantSoundPatched";
  const FAST_MODE = true;          // 极速模式：收到 queue 事件立即响并切前台
  const FAST_DEDUPE_MS = 1000;     // 极速模式自身去重
  const DUPLICATE_MS = 2500;       // 页面随后补响的那一声，在这个窗口内视为重复
  let audio = null;
  let lastMessageAt = 0;
  let lastFastOrderAt = 0;

  // 预加载音频，第一次响也能更快出声
  try {
    audio = new Audio(SOUND);
    audio.preload = "auto";
    audio.load();
  } catch {
    /* ignore */
  }

  // 页面在“用户新消息”时也会响提示音，记录时间，避免把消息提示音也当成新单抢焦点
  window.addEventListener("kefu:live", event => {
    const detail = event?.detail;
    if (!detail) return;

    if (detail.type === "message") {
      lastMessageAt = Date.now();
      return;
    }

    // queue 事件通常就是新单进队列：无论提示音开关如何，都要通知自动接手逻辑
    if (detail.type === "queue") {
      try {
        window.postMessage(
          { grabAssistant: "queue-event", ticketId: detail.ticketId ?? null },
          location.origin
        );
      } catch {
        /* ignore */
      }
      // 声音/切前台仍受极速模式与提示音开关控制；抢单逻辑不受影响
      if (FAST_MODE) fastOrder();
    }
  });

  function fastOrder() {
    const now = Date.now();
    if (now - lastFastOrderAt < FAST_DEDUPE_MS) return;
    lastFastOrderAt = now;

    // 页面提示音开关关闭时不打扰
    try {
      if (localStorage.getItem("kefu-admin-queue-sound") !== "1") return;
    } catch {
      return;
    }

    play();
    try {
      if (document.visibilityState === "visible" && document.hasFocus()) return;
      window.postMessage({ grabAssistant: "focus-tab" }, location.origin);
    } catch {
      /* ignore */
    }
  }

  function scheduleFocus() {
    setTimeout(() => {
      try {
        // 页面已经在前台就不打扰
        if (document.visibilityState === "visible" && document.hasFocus()) return;
        // 刚响过用户消息提示音，不抢焦点
        if (Date.now() - lastMessageAt < 1200) return;
        window.postMessage({ grabAssistant: "focus-tab" }, location.origin);
      } catch {
        /* ignore */
      }
    }, 0);
  }

  function play() {
    try {
      if (!audio) audio = new Audio(SOUND);
      audio.currentTime = 0;
      const result = audio.play();
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch {
      /* 自动播放被拦截时忽略，等下一次用户交互 */
    }
  }

  // 页面用 AudioContext + sine 880Hz 合成提示音，这里在 start 时静音并播放自定义音效
  function patch(ContextCtor) {
    if (!ContextCtor || !ContextCtor.prototype || ContextCtor.prototype[PATCHED]) return;
    const realCreateOscillator = ContextCtor.prototype.createOscillator;
    if (typeof realCreateOscillator !== "function") return;

    ContextCtor.prototype.createOscillator = function (...args) {
      const oscillator = realCreateOscillator.apply(this, args);
      let gainNode = null;

      const realConnect = oscillator.connect;
      oscillator.connect = function (destination, ...rest) {
        if (destination && destination.gain &&
            typeof destination.gain.cancelScheduledValues === "function") {
          gainNode = destination;
        }
        return realConnect.call(oscillator, destination, ...rest);
      };

      const realStart = oscillator.start;
      oscillator.start = function (...startArgs) {
        try {
          const frequency = Number(oscillator.frequency?.value);
          if (oscillator.type === "sine" && Math.abs(frequency - 880) < 1 && gainNode) {
            const now = gainNode.context.currentTime;
            gainNode.gain.cancelScheduledValues(now);
            gainNode.gain.setValueAtTime(0, now);

            if (Date.now() - lastFastOrderAt >= DUPLICATE_MS) {
              play();
              scheduleFocus();
            } else {
              // 极速模式已经响过；若这是紧接着的消息提示音，仍然换成 dadada
              setTimeout(() => {
                if (Date.now() - lastMessageAt < 150) play();
              }, 80);
            }
          }
        } catch {
          /* 判断失败就保持原样 */
        }
        return realStart.apply(oscillator, startArgs);
      };

      return oscillator;
    };

    ContextCtor.prototype[PATCHED] = true;
  }

  patch(window.AudioContext);
  if (window.webkitAudioContext && window.webkitAudioContext !== window.AudioContext) {
    patch(window.webkitAudioContext);
  }
})();
