### Fixed

- **A repeat request could show the TTFB and transfer size of an earlier request to the same URL.** The network observer took the last resource-timing entry for the URL. A fetch is reported when its headers arrive, before the browser writes its own entry, so that last entry was often from an earlier call. Now the observer uses only an entry that started after the request, and it omits the timing when there is none. It also looks up a relative URL by its absolute name, so a relative XHR now has its TTFB and size.
