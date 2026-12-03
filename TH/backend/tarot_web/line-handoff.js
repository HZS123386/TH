(function(root){
  'use strict';
  const addFriendUrl='https://line.me/R/ti/p/TrGGcMWmuV';

  function newRequestKey(){
    return Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
  }

  root.TarotLine=Object.freeze({addFriendUrl,newRequestKey});
})(typeof window==='undefined'?globalThis:window);
